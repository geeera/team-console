// #780 «Живые блоки» prototype: the `tc-design/v1` document (UX spec addendum §1) and the component registry the
// renderer and the inspector read. Not a contract: the production slice puts both in `@shared/contracts` with
// `tc-design check`. Every value is a kit name or a token name; nothing here is CSS.

export type DesignDevice = 'mac' | 'phone';
export type SpaceToken =
  'space-0' | 'space-1' | 'space-2' | 'space-3' | 'space-4' | 'space-6' | 'space-8' | 'space-10';
export type TextStyle = 'display-xl' | 'display-lg' | 'title' | 'body' | 'body-sm' | 'caption' | 'mono';
export type TextColor = 'text' | 'text-2' | 'text-3' | 'accent-text' | 'warning-text' | 'danger-text';
export type Surface = 'none' | 'surface' | 'sunken' | 'night';

export interface StackLayout {
  readonly dir: 'row' | 'col';
  readonly gap: SpaceToken;
  readonly pad: SpaceToken;
  readonly align: 'start' | 'center' | 'end' | 'stretch';
  readonly justify: 'start' | 'center' | 'end' | 'between';
  readonly wrap: boolean;
  readonly grow: boolean;
  readonly surface: Surface;
}

interface NodeBase {
  readonly id: string;
  /** The layer name the owner sees; the agent writes it, the owner does not rename in v1. */
  readonly name?: string;
  readonly hidden?: boolean;
}

export interface StackNode extends NodeBase {
  readonly type: 'stack';
  readonly layout: StackLayout;
  readonly children: readonly DesignNode[];
}

export interface TextNode extends NodeBase {
  readonly type: 'text';
  readonly text: string;
  readonly style: TextStyle;
  readonly color: TextColor;
  /** Owner-typed text waits for the agent to turn it into copy keys (spec §0 Q6). */
  readonly draft?: boolean;
}

export type PropValue = string | number | boolean;

export interface ComponentNode extends NodeBase {
  readonly type: 'component';
  readonly component: ComponentName;
  readonly props: Readonly<Record<string, PropValue>>;
  readonly children?: readonly DesignNode[];
}

export type DesignNode = StackNode | TextNode | ComponentNode;

export interface DesignFrame {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly device: DesignDevice;
  readonly root: StackNode;
}

export interface DesignDoc {
  readonly schema: 'tc-design/v1';
  readonly issue: number;
  readonly round: string;
  readonly title: string;
  readonly frames: readonly DesignFrame[];
}

export const DEVICE_SIZE: Readonly<Record<DesignDevice, { readonly w: number; readonly h: number }>> = {
  mac: { w: 1440, h: 900 },
  phone: { w: 375, h: 812 },
};

// ───────────── the registry (spec §0 Q3) ─────────────

export type PropKind = 'text' | 'enum' | 'bool' | 'number';

export interface PropSpec {
  readonly key: string;
  readonly label: { readonly ru: string; readonly en: string };
  readonly kind: PropKind;
  readonly options?: readonly string[];
}

export interface ComponentSpec {
  readonly label: string;
  readonly source: 'kit' | 'domain';
  readonly props: readonly PropSpec[];
  readonly acceptsChildren: boolean;
  /** Tokens the component reads, shown read-only in the inspector. */
  readonly tokens: readonly string[];
}

const L = (ru: string, en: string): { ru: string; en: string } => ({ ru, en });
const LABEL: PropSpec = { key: 'label', label: L('Текст', 'Label'), kind: 'text' };

export const REGISTRY = {
  Button: {
    label: 'Button',
    source: 'kit',
    acceptsChildren: false,
    props: [
      LABEL,
      {
        key: 'variant',
        label: L('Вариант', 'Variant'),
        kind: 'enum',
        options: ['primary', 'secondary', 'quiet', 'danger'],
      },
      { key: 'size', label: L('Размер', 'Size'), kind: 'enum', options: ['sm', 'md'] },
      {
        key: 'icon',
        label: L('Иконка', 'Icon'),
        kind: 'enum',
        options: ['', 'play', 'pause', 'check', 'x', 'refresh', 'settings'],
      },
    ],
    tokens: ['--accent', '--on-accent', '--border-strong', '--r-md', '--fs-sm', '--space-4'],
  },
  Chip: {
    label: 'Chip',
    source: 'kit',
    acceptsChildren: false,
    props: [
      LABEL,
      {
        key: 'tone',
        label: L('Тон', 'Tone'),
        kind: 'enum',
        options: ['neutral', 'accent', 'success', 'warning', 'danger'],
      },
      { key: 'dot', label: L('Точка', 'Dot'), kind: 'bool' },
    ],
    tokens: ['--accent-soft', '--accent-text', '--r-pill', '--fs-xs'],
  },
  Card: {
    label: 'Card',
    source: 'kit',
    acceptsChildren: true,
    props: [
      {
        key: 'stamp',
        label: L('Печать', 'Stamp'),
        kind: 'enum',
        options: ['', 'positive', 'negative', 'neutral'],
      },
      { key: 'flush', label: L('Без отступов', 'Flush'), kind: 'bool' },
    ],
    tokens: ['--surface', '--border', '--r-lg', '--shadow-1', '--space-4'],
  },
  Callout: {
    label: 'Callout',
    source: 'kit',
    acceptsChildren: true,
    props: [
      {
        key: 'tone',
        label: L('Тон', 'Tone'),
        kind: 'enum',
        options: ['neutral', 'success', 'warning', 'danger'],
      },
    ],
    tokens: ['--warning-soft', '--warning-text', '--r-md', '--space-3'],
  },
  Banner: {
    label: 'Banner',
    source: 'kit',
    acceptsChildren: true,
    props: [{ key: 'tone', label: L('Тон', 'Tone'), kind: 'enum', options: ['warning', 'danger'] }],
    tokens: ['--warning-soft', '--warning-text', '--border-w-strong'],
  },
  StateBlock: {
    label: 'StateBlock',
    source: 'kit',
    acceptsChildren: false,
    props: [
      { key: 'kind', label: L('Вид', 'Kind'), kind: 'enum', options: ['empty', 'error', 'loading'] },
      { key: 'title', label: L('Заголовок', 'Title'), kind: 'text' },
      { key: 'description', label: L('Описание', 'Description'), kind: 'text' },
      { key: 'compact', label: L('Компактно', 'Compact'), kind: 'bool' },
    ],
    tokens: ['--text-2', '--font-display', '--space-6'],
  },
  Switch: {
    label: 'Switch',
    source: 'kit',
    acceptsChildren: false,
    props: [
      { key: 'on', label: L('Включено', 'On'), kind: 'bool' },
      { key: 'label', label: L('Подпись (для чтения)', 'Accessible label'), kind: 'text' },
    ],
    tokens: ['--switch-track', '--accent', '--r-pill'],
  },
  Stats: {
    label: 'Stats',
    source: 'kit',
    acceptsChildren: true,
    props: [{ key: 'columns', label: L('Колонки', 'Columns'), kind: 'number' }],
    tokens: ['--border', '--space-4'],
  },
  Stat: {
    label: 'Stat',
    source: 'kit',
    acceptsChildren: false,
    props: [
      { key: 'label', label: L('Подпись', 'Label'), kind: 'text' },
      { key: 'value', label: L('Значение', 'Value'), kind: 'text' },
      { key: 'sub', label: L('Пояснение', 'Sub'), kind: 'text' },
      { key: 'tone', label: L('Тон', 'Tone'), kind: 'enum', options: ['neutral', 'success', 'danger'] },
    ],
    tokens: ['--font-display', '--fs-2xl', '--text-2', '--success-text'],
  },
  LiveDot: {
    label: 'LiveDot',
    source: 'kit',
    acceptsChildren: false,
    props: [{ key: 'tone', label: L('Тон', 'Tone'), kind: 'enum', options: ['accent', 'success'] }],
    tokens: ['--accent', '--dur-pulse'],
  },
  Meter: {
    label: 'Meter',
    source: 'kit',
    acceptsChildren: false,
    props: [
      { key: 'value', label: L('Значение', 'Value'), kind: 'number' },
      { key: 'max', label: L('Максимум', 'Max'), kind: 'number' },
    ],
    tokens: ['--accent', '--bg-sunken', '--r-pill'],
  },
  TeamNode: {
    label: 'TeamGraphNode',
    source: 'domain',
    acceptsChildren: false,
    props: [
      { key: 'name', label: L('Роль', 'Role'), kind: 'text' },
      {
        key: 'family',
        label: L('Семейство', 'Family'),
        kind: 'enum',
        options: ['intake', 'plan', 'build', 'check', 'guard', 'ship'],
      },
      {
        key: 'state',
        label: L('Состояние', 'State'),
        kind: 'enum',
        options: ['idle', 'queued', 'working', 'waiting'],
      },
      { key: 'line', label: L('Строка состояния', 'Status line'), kind: 'text' },
      { key: 'model', label: L('Модель', 'Model'), kind: 'text' },
      { key: 'chips', label: L('Задачи', 'Tasks'), kind: 'text' },
    ],
    tokens: ['--night-surface', '--night-border-strong', '--role-*', '--night-text'],
  },
  FlowArrow: {
    label: 'FlowArrow',
    source: 'domain',
    acceptsChildren: false,
    props: [
      { key: 'dir', label: L('Направление', 'Direction'), kind: 'enum', options: ['row', 'col'] },
      { key: 'active', label: L('Идёт работа', 'Active'), kind: 'bool' },
    ],
    tokens: ['--night-border-strong', '--night-build'],
  },
} as const satisfies Readonly<Record<string, ComponentSpec>>;

export type ComponentName = keyof typeof REGISTRY;

export function specOf(name: ComponentName): ComponentSpec {
  return REGISTRY[name];
}

// ───────────── builders (keep the sample documents readable) ─────────────

let seq = 0;
const nid = (prefix: string): string => `${prefix}${(seq += 1)}`;
const DEF: StackLayout = {
  dir: 'col',
  gap: 'space-4',
  pad: 'space-0',
  align: 'stretch',
  justify: 'start',
  wrap: false,
  grow: false,
  surface: 'none',
};

function stack(name: string, layout: Partial<StackLayout>, children: DesignNode[]): StackNode {
  return { id: nid('s'), type: 'stack', name, layout: { ...DEF, ...layout }, children };
}
function text(value: string, style: TextStyle = 'body', color: TextColor = 'text'): TextNode {
  return { id: nid('t'), type: 'text', text: value, style, color };
}
function comp(
  component: ComponentName,
  props: Record<string, PropValue>,
  children?: DesignNode[],
): ComponentNode {
  return children === undefined
    ? { id: nid('c'), type: 'component', component, props }
    : { id: nid('c'), type: 'component', component, props, children };
}
const arrow = (dir: 'row' | 'col', active: boolean): ComponentNode => comp('FlowArrow', { dir, active });
const node = (
  name: string,
  family: string,
  state: string,
  line: string,
  model = '',
  chips = '',
): ComponentNode => comp('TeamNode', { name, family, state, line, model, chips });

// ───────────── #781 «Команда» as live blocks ─────────────

function graph781(dir: 'row' | 'col'): StackNode {
  return stack(
    dir === 'row' ? 'Схема' : 'Схема (колонка)',
    {
      dir,
      gap: 'space-2',
      pad: dir === 'row' ? 'space-8' : 'space-4',
      align: 'center',
      surface: 'night',
      grow: true,
    },
    [
      node('PM', 'intake', 'idle', 'свободна', 'Opus 5.5'),
      arrow(dir, false),
      node('Очередь', 'plan', 'queued', 'задач: 7'),
      arrow(dir, true),
      node('Оркестратор', 'plan', 'working', 'шаг 3 из 20', 'Opus 5.5'),
      arrow(dir, true),
      node('Разработчики', 'build', 'working', 'в работе 2 · в очереди 1', 'Sonnet 5', '#412 #418 ⏱#420'),
      arrow(dir, true),
      node('QA', 'check', 'working', 'в работе 1', 'Sonnet 5'),
      arrow(dir, false),
      node('Слияние', 'ship', 'queued', 'PR ждут: 2 · влито 3'),
    ],
  );
}

export const DOC_781: DesignDoc = {
  schema: 'tc-design/v1',
  issue: 781,
  round: 'v4',
  title: 'Команда как живая схема',
  frames: [
    {
      id: 'f781-mac',
      name: 'Идёт прогон',
      state: 'running',
      device: 'mac',
      root: stack('Страница', { gap: 'space-6', pad: 'space-8' }, [
        stack('Шапка', { dir: 'row', justify: 'between', align: 'center' }, [
          stack('Заголовок', { gap: 'space-1' }, [
            text('Команда', 'display-xl'),
            text('Разработчики работают: в работе 2, в очереди 1. Обновлено 15:11', 'body-sm', 'text-2'),
          ]),
          stack('Действия', { dir: 'row', gap: 'space-3', align: 'center' }, [
            comp('LiveDot', { tone: 'accent' }),
            comp('Chip', { label: 'Идёт · шаг 3 из 20', tone: 'accent', dot: false }),
            comp('Button', { label: 'Остановить', variant: 'secondary', size: 'md', icon: 'pause' }),
          ]),
        ]),
        comp('Stats', { columns: 4 }, [
          comp('Stat', { label: 'В работе', value: '2', sub: 'разработчики', tone: 'neutral' }),
          comp('Stat', { label: 'В очереди', value: '1', sub: 'ждёт раннера', tone: 'neutral' }),
          comp('Stat', { label: 'Ждут слияния', value: '2', sub: 'PR', tone: 'neutral' }),
          comp('Stat', { label: 'Влито', value: '3', sub: 'за прогон', tone: 'success' }),
        ]),
        graph781('row'),
        stack('Сейчас и PR', { dir: 'row', gap: 'space-6', align: 'stretch' }, [
          stack('Сейчас', { gap: 'space-3', grow: true }, [
            comp('Card', { stamp: '', flush: false }, [
              stack('Сейчас', { gap: 'space-3' }, [
                text('Сейчас', 'title'),
                stack('Задача #412', { dir: 'row', justify: 'between', align: 'center' }, [
                  text('#412 Ширина доски на iPad · 18 мин', 'body-sm'),
                  comp('Chip', { label: 'PR 455', tone: 'accent', dot: false }),
                ]),
                stack('Задача #418', { dir: 'row', justify: 'between', align: 'center' }, [
                  text('#418 Подписи к экранам · 6 мин', 'body-sm'),
                  comp('Chip', { label: 'в работе', tone: 'neutral', dot: true }),
                ]),
                stack('Задача #420', { dir: 'row', justify: 'between', align: 'center' }, [
                  text('#420 Тёмная тема мини-карты', 'body-sm', 'text-2'),
                  comp('Chip', { label: 'ждёт раннера', tone: 'warning', dot: true }),
                ]),
              ]),
            ]),
          ]),
          stack('Слияние', { gap: 'space-3', grow: true }, [
            comp('Card', { stamp: 'positive', flush: false }, [
              stack('Влито', { gap: 'space-2' }, [
                text('Влито за прогон', 'title'),
                text('PR 451 · PR 452 · PR 453 — проверки пройдены, CI зелёный', 'body-sm', 'text-2'),
                comp('Meter', { value: 3, max: 5 }),
              ]),
            ]),
          ]),
        ]),
        comp('Callout', { tone: 'neutral' }, [
          text('Помогают: Архитектор · UX · UI · DevOps · Аналитик · Секретарь (выкл.)', 'body-sm', 'text-2'),
        ]),
      ]),
    },
    {
      id: 'f781-phone',
      name: 'Идёт прогон',
      state: 'running',
      device: 'phone',
      root: stack('Страница', { gap: 'space-4', pad: 'space-4' }, [
        text('Команда', 'display-lg'),
        stack('Статус', { dir: 'row', gap: 'space-2', align: 'center' }, [
          comp('LiveDot', { tone: 'accent' }),
          comp('Chip', { label: 'Идёт · шаг 3 из 20', tone: 'accent', dot: false }),
        ]),
        comp('Banner', { tone: 'warning' }, [
          text('Ждёт вашего решения · 1 вопрос', 'body-sm', 'warning-text'),
        ]),
        comp('Stats', { columns: 2 }, [
          comp('Stat', { label: 'В работе', value: '2', sub: '', tone: 'neutral' }),
          comp('Stat', { label: 'Влито', value: '3', sub: 'за прогон', tone: 'success' }),
        ]),
        graph781('col'),
      ]),
    },
  ],
};

// ───────────── #688 Settings › Team as live blocks ─────────────

function roleRow(name: string, detail: string, model: string, on: boolean): StackNode {
  return stack(`Роль · ${name}`, { dir: 'row', justify: 'between', align: 'center', gap: 'space-4' }, [
    stack('Описание', { gap: 'space-1' }, [text(name, 'title'), text(detail, 'body-sm', 'text-2')]),
    stack('Управление', { dir: 'row', gap: 'space-3', align: 'center' }, [
      comp('Chip', { label: model, tone: on ? 'neutral' : 'warning', dot: true }),
      comp('Switch', { on, label: `${name}: включена` }),
    ]),
  ]);
}

function roles688(): DesignNode[] {
  return [
    comp('Card', { stamp: '', flush: false }, [
      stack('Роли', { gap: 'space-4' }, [
        roleRow('PM', 'планирует спринт и отвечает в чате', 'Opus 5.5', true),
        roleRow('Разработчик', 'обычные задачи · до 2 сразу · до 40 мин', 'Sonnet 5', true),
        roleRow('Разработчик · сложные', 'миграции и производительность', 'Opus 5.5', false),
        roleRow('QA', 'проверяет каждый PR', 'Sonnet 5', true),
      ]),
    ]),
  ];
}

export const DOC_688: DesignDoc = {
  schema: 'tc-design/v1',
  issue: 688,
  round: 'v2',
  title: 'Настройки › Команда',
  frames: [
    {
      id: 'f688-mac',
      name: 'Роли',
      state: 'roles',
      device: 'mac',
      root: stack('Страница', { gap: 'space-6', pad: 'space-10' }, [
        stack('Заголовок', { gap: 'space-1' }, [
          text('Настройки › Команда', 'display-xl'),
          text(
            'Модели, лимиты и проверки команды team-console. Изменения вступают в силу со следующей задачи.',
            'body',
            'text-2',
          ),
        ]),
        comp('Callout', { tone: 'warning' }, [
          stack('Бюджет', { gap: 'space-2' }, [
            text('Бюджет месяца израсходован на 82 %', 'title', 'warning-text'),
            comp('Meter', { value: 82, max: 100 }),
            text('При 100 % команда встанет на паузу до следующего месяца.', 'body-sm', 'text-2'),
          ]),
        ]),
        ...roles688(),
        stack('Сохранение', { dir: 'row', justify: 'end', gap: 'space-3' }, [
          comp('Button', { label: 'Отменить', variant: 'quiet', size: 'md', icon: '' }),
          comp('Button', { label: 'Сохранить', variant: 'primary', size: 'md', icon: 'check' }),
        ]),
      ]),
    },
    {
      id: 'f688-phone',
      name: 'Роли',
      state: 'roles',
      device: 'phone',
      root: stack('Страница', { gap: 'space-4', pad: 'space-4' }, [
        text('Команда', 'display-lg'),
        comp('Callout', { tone: 'warning' }, [
          text('Бюджет израсходован на 82 %', 'body-sm', 'warning-text'),
        ]),
        ...roles688(),
        comp('Button', { label: 'Сохранить', variant: 'primary', size: 'md', icon: 'check' }),
      ]),
    },
  ],
};

// ───────────── #1042 Start / stop as live blocks ─────────────

function tasks1042(compact: boolean): DesignNode {
  return comp('Card', { stamp: '', flush: false }, [
    stack('Задачи команды', { gap: 'space-4' }, [
      text('Задачи команды', 'display-lg'),
      stack('Запустить сейчас', { gap: 'space-2' }, [
        text('Запустить сейчас', 'title'),
        text(
          'Ревью и чат с PM запускаются со своих мест: из pull request и из чата команды.',
          'body-sm',
          'text-2',
        ),
        comp('Button', { label: 'Запустить', variant: 'primary', size: compact ? 'md' : 'sm', icon: 'play' }),
      ]),
      comp('StateBlock', {
        kind: 'empty',
        title: 'Сейчас ничего не выполняется',
        description: 'Запустите команду: она по шагам возьмёт одобренные задачи.',
        compact: true,
      }),
      comp('Button', { label: 'Запустить команду', variant: 'secondary', size: 'md', icon: 'play' }),
    ]),
  ]);
}

export const DOC_1042: DesignDoc = {
  schema: 'tc-design/v1',
  issue: 1042,
  round: 'v2',
  title: 'Старт и стоп команды',
  frames: [
    {
      id: 'f1042-mac',
      name: 'Не запущена',
      state: 'idle',
      device: 'mac',
      root: stack('Страница', { dir: 'row', gap: 'space-8', pad: 'space-10', align: 'start' }, [
        stack('Доска', { gap: 'space-4', grow: true }, [
          text('Спринт 12', 'display-xl'),
          comp('Stats', { columns: 3 }, [
            comp('Stat', { label: 'Задачи', value: '7', sub: 'в спринте', tone: 'neutral' }),
            comp('Stat', { label: 'Готово', value: '3', sub: 'из 7', tone: 'success' }),
            comp('Stat', { label: 'CI', value: '1', sub: 'PR упал', tone: 'danger' }),
          ]),
        ]),
        stack('Панель', { gap: 'space-4' }, [tasks1042(false)]),
      ]),
    },
    {
      id: 'f1042-phone',
      name: 'Не запущена',
      state: 'idle',
      device: 'phone',
      root: stack('Страница', { gap: 'space-4', pad: 'space-4' }, [tasks1042(true)]),
    },
  ],
};

export const LIVE_DOCS: Readonly<Record<number, DesignDoc>> = { 781: DOC_781, 688: DOC_688, 1042: DOC_1042 };
