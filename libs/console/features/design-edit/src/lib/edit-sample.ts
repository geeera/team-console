import type { DesignDocument, DesignNode, DesignStackLayout } from '@shared/contracts';

// A small `tc-design/v1` round for the editor's specs and stories: one Mac frame with a title, three Stats and a Card.

export const EDIT_SAMPLE_SHA = 'a'.repeat(40);

const LAYOUT: DesignStackLayout = {
  dir: 'col',
  gap: 'space-6',
  pad: 'space-8',
  align: 'stretch',
  justify: 'start',
  wrap: false,
  grow: false,
  surface: 'none',
};

const stat = (id: string, label: string, value: string): DesignNode => ({
  id,
  type: 'component',
  component: 'Stat',
  props: { label, value, tone: 'neutral' },
});

export const EDIT_SAMPLE_DOC: DesignDocument = {
  schema: 'tc-design/v1',
  issue: 781,
  round: 'v3',
  title: 'Команда',
  frames: [
    {
      id: 'f-mac',
      name: 'Идёт прогон',
      state: 'running',
      device: 'mac',
      root: {
        id: 'root',
        type: 'stack',
        name: 'Страница',
        layout: LAYOUT,
        children: [
          { id: 't1', type: 'text', text: 'Обновлено 15:11', style: 'body-sm', color: 'text-2' },
          {
            id: 'stats',
            type: 'component',
            component: 'Stats',
            props: { columns: 3 },
            children: [stat('s1', 'В работе', '2'), stat('s2', 'В очереди', '1'), stat('s3', 'Влито', '7')],
          },
          {
            id: 'card',
            type: 'component',
            component: 'Card',
            props: {},
            slots: { title: [{ id: 't2', type: 'text', text: 'Карточка', style: 'title', color: 'text' }] },
          },
        ],
      },
    },
  ],
};
