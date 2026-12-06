import { checkDesignDoc, DESIGN_COMPONENTS, designChildrenOf, type DesignNode } from '@shared/contracts';
import { FIXTURE_DOC } from './fixture-doc';

describe('the renderer fixture', () => {
  it('passes the tc-design/v1 check', () => {
    expect(checkDesignDoc(FIXTURE_DOC)).toEqual({ ok: true, doc: FIXTURE_DOC });
  });

  it('uses every registry component, so the renderer spec draws each one', () => {
    const used = new Set<string>();
    const walk = (node: DesignNode): void => {
      if (node.type === 'component') used.add(node.component);
      designChildrenOf(node).forEach(walk);
    };
    const checked = checkDesignDoc(FIXTURE_DOC);
    if (!checked.ok) throw new Error(checked.reason.detail);
    checked.doc.frames.forEach((frame) => walk(frame.root));

    expect([...used].sort()).toEqual(Object.keys(DESIGN_COMPONENTS).sort());
  });
});
