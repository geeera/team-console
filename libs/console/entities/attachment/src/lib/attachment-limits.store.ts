import { computed, inject, Injectable, signal } from '@angular/core';
import type { AttachmentLimitsDto } from '@shared/contracts';
import { AttachmentsApi } from './attachments.api';

export type AttachmentLimitsOn = Extract<AttachmentLimitsDto, { enabled: true }>;

/**
 * Whether files are on for a project, and its limits, read once per project and shared by every screen (#1555). Off
 * until the answer says otherwise: while it is read, when it fails and when it says `enabled: false`, nothing about
 * files shows. A failed read is not kept, so the next screen that asks tries again.
 */
@Injectable({ providedIn: 'root' })
export class AttachmentLimits {
  private readonly api = inject(AttachmentsApi);
  private readonly known = signal<ReadonlyMap<string, AttachmentLimitsDto>>(new Map());
  private readonly reads = new Map<string, Promise<AttachmentLimitsOn | null>>();

  /** The limits already read, reactively; `null` is "off or not known". Reads nothing. */
  readonly byProject = computed(
    () =>
      (slug: string): AttachmentLimitsOn | null =>
        onOnly(this.known().get(slug)),
  );

  /** Reads the project's limits unless they are known or on their way. */
  load(slug: string): Promise<AttachmentLimitsOn | null> {
    const known = this.known().get(slug);
    if (known !== undefined) {
      return Promise.resolve(onOnly(known));
    }
    const running = this.reads.get(slug);
    if (running !== undefined) {
      return running;
    }
    const read = this.read(slug);
    this.reads.set(slug, read);
    return read;
  }

  private async read(slug: string): Promise<AttachmentLimitsOn | null> {
    const answer = await this.api.limits(slug);
    this.reads.delete(slug);
    if (!answer.ok) {
      return null;
    }
    this.known.update((before) => new Map(before).set(slug, answer.value));
    return onOnly(answer.value);
  }
}

function onOnly(limits: AttachmentLimitsDto | undefined): AttachmentLimitsOn | null {
  return limits?.enabled === true ? limits : null;
}
