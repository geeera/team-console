import type { GateSource } from '@shared/contracts';
import { auditedWrite, type NewAuditEvent } from '../accounts/audit.repo';

export interface GateSourceWrite {
  readonly slug: string;
  readonly gateSource: GateSource;
  readonly audit: NewAuditEvent;
}

/**
 * `projects.gate_source` (migration 0055, #1103): which gate decides the project's merges. The owner's switch is the
 * only writer; a write that changes nothing writes no audit row (`auditedWrite`), so a repeat leaves no trace.
 */
export class GateSourceRepo {
  constructor(private readonly db: D1Database) {}

  async find(slug: string): Promise<GateSource | null> {
    const row = await this.db
      .prepare(`SELECT gate_source FROM projects WHERE slug = ?1`)
      .bind(slug)
      .first<{ gate_source: GateSource }>();
    return row?.gate_source ?? null;
  }

  /** Returns whether the stored value changed. */
  async set(write: GateSourceWrite): Promise<boolean> {
    const [update] = await this.db.batch([
      ...auditedWrite(
        this.db,
        this.db
          .prepare(`UPDATE projects SET gate_source = ?2 WHERE slug = ?1 AND gate_source IS NOT ?2`)
          .bind(write.slug, write.gateSource),
        write.audit,
      ),
    ]);
    return update?.meta.changes === 1;
  }
}
