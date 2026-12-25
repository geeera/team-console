/** Invented sample content, shared by every direction so that only the design differs. No real people or projects. */
export const NOW = '25 декабря, 14:32';
export const project = {
  name: 'demo-shop', goal: 'Открыть оплату картой до 15 января', demo: '1 января', demoIn: 'через 7 дней',
  sprint: 'Спринт 4', done: 11, total: 18, ci: '1 PR не прошёл', runner: 'Mac mini на связи', limit: '41 % за 5 часов', cost: '18,40 $ за спринт',
};
export const projects = [
  { name: 'demo-shop', waiting: 6, state: 'Команда работает', line: 'Спринт 4 · демо через 7 дней' },
  { name: 'sample-blog', waiting: 0, state: 'Тихо', line: 'Нет текущего спринта' },
];
export const team = [
  { role: 'PM', doing: 'Отвечает в чате', live: true }, { role: 'Разработчик', doing: '#214 Оплата картой', live: true },
  { role: 'Ревью', doing: 'Ждёт PR #231', live: false }, { role: 'Дизайнер', doing: 'Свободен', live: false },
];

/** Questions. kind: decision | design | action | release. `advice` is what the team recommends. */
export const questions = [
  { id: 219, kind: 'decision', tags: ['Деньги'], title: 'Какого платёжного провайдера подключаем первым?', age: '2 часа', blocks: 3,
    body: 'От ответа зависят три задачи спринта. Оба провайдера принимают карты и Apple Pay. Разница в комиссии и сроке подключения: у первого договор подписывается онлайн, у второго проверка документов занимает до десяти рабочих дней.',
    options: [
      { id: 'a', label: 'Провайдер А', note: '2,9 % с платежа, подключение за день', advised: true },
      { id: 'b', label: 'Провайдер Б', note: '2,4 % с платежа, подключение до 10 дней' },
      { id: 'c', label: 'Отложить оплату до следующего спринта', note: 'Цель «до 15 января» сдвинется примерно на две недели' },
    ], advice: 'Провайдер А. Успеваем к демо, а сменить провайдера позже — около двух дней работы.', cost: 'Бесплатно сейчас, 2,9 % с платежа потом' },
  { id: 222, kind: 'design', tags: [], title: 'Корзина: итог и кнопка оплаты всегда на экране', age: '40 минут', blocks: 1, design: 'cart',
    body: 'Сейчас кнопка оплаты уезжает вниз уже при четырёх товарах. В новом варианте итог закреплён справа, а на телефоне — внизу.', advice: 'Утвердить. Контраст и клавиатура проверены.', cost: 'Около 1 дня работы' },
  { id: 225, kind: 'design', tags: [], title: 'Статус заказа одной строкой времени', age: '3 часа', blocks: 0, design: 'order', body: 'Вместо таблицы статусов — понятная последовательность: оплачен, собран, в пути, доставлен.', advice: 'Утвердить.', cost: 'Около 2 дней работы' },
  { id: 217, kind: 'action', tags: ['Нужны вы'], title: 'Подтвердить домен магазина у регистратора', age: 'вчера', blocks: 1,
    body: 'Войдите к регистратору и добавьте запись TXT. Команда не может сделать это без вашего пароля. Займёт около пяти минут.', advice: null, cost: null },
  { id: 228, kind: 'decision', tags: ['Юридическое'], title: 'Можно ли хранить адреса доставки покупателей, которые оформили заказ без регистрации, дольше тридцати дней, если они сами отметили «Запомнить меня на этом устройстве»?', age: '5 часов', blocks: 0,
    body: 'Текст согласия готов. Если срок останется тридцать дней, менять ничего не нужно.', options: [
      { id: 'a', label: 'Оставить 30 дней', note: 'Ничего не меняем', advised: true }, { id: 'b', label: 'Хранить 12 месяцев', note: 'Нужно обновить согласие и политику' },
    ], advice: 'Оставить 30 дней: меньше данных — меньше риска.', cost: 'Бесплатно' },
  { id: 230, kind: 'release', tags: [], title: 'Выпускаем спринт 3 на боевой сайт?', age: '20 минут', blocks: 0, body: 'Вошло: поиск по каталогу, новые карточки товара, исправление скидок. Все проверки зелёные.', advice: 'Выпускать.', cost: 'Откат занимает около двух минут' },
];

/** Designs. state: waits | working | merged | nopics. `was`/`now` name the pictures in shots.js. */
export const designs = [
  { key: 'cart', issue: 222, title: 'Корзина: итог и кнопка оплаты всегда на экране', state: 'waits', age: '40 минут', screens: ['Корзина', 'Пустая корзина'],
    why: 'При четырёх товарах кнопка оплаты уезжает за край экрана.', changes: ['Итог закреплён справа, на телефоне — внизу', 'Одна главная кнопка вместо двух', 'Скидка показана отдельной строкой'], comments: [{ who: 'PM', text: 'На телефоне панель занимает 96 px, товар под ней виден.' }] },
  { key: 'order', issue: 225, title: 'Статус заказа одной строкой времени', state: 'waits', age: '3 часа', screens: ['Заказ'], why: 'Покупатели спрашивают в поддержке, где заказ, хотя ответ есть в таблице.', changes: ['Четыре шага вместо таблицы', 'Дата доставки крупно, вверху'], comments: [] },
  { key: 'card', issue: 208, title: 'Карточка товара с крупным фото', state: 'merged', age: '4 дня', screens: ['Товар'], why: 'Фото занимало четверть экрана.', changes: ['Фото на половину экрана', 'Размеры — кнопками, а не списком'], comments: [] },
  { key: 'search', issue: 211, title: 'Поиск по каталогу', state: 'merged', age: '6 дней', screens: ['Поиск'], why: 'Поиска не было.', changes: ['Подсказки после второй буквы'], comments: [], isNew: true },
  { key: 'pay', issue: 214, title: 'Экран оплаты картой', state: 'working', age: '1 час', screens: ['Оплата'], why: 'Часть цели «оплата до 15 января».', changes: ['Дизайнер рисует состояния ошибок'], comments: [], isNew: true },
  { key: 'mail', issue: 233, title: 'Письмо с чеком', state: 'nopics', age: '10 минут', screens: [], why: 'Экранов пока нет, описание — в задаче.', changes: [], comments: [] },
];

/** Board. lane: next | doing | review | blocked | done */
export const tasks = [
  { id: 214, title: 'Оплата картой', lane: 'doing', size: 'сложная', who: 'Разработчик', since: '38 мин', step: 'Пишет тесты' },
  { id: 221, title: 'Скидка в итоге корзины считается дважды, если промокод введён после выбора доставки', lane: 'doing', size: 'лёгкая', who: 'Разработчик', since: '6 мин', step: 'Ищет причину' },
  { id: 208, title: 'Фильтр по размеру', lane: 'review', size: 'средняя', pr: 231, ci: 'fail', note: 'CI не пройден: 2 теста' },
  { id: 212, title: 'Адрес доставки с подсказками', lane: 'review', size: 'средняя', pr: 229, ci: 'ok', note: 'Ревью идёт' },
  { id: 219, title: 'Платёжный провайдер', lane: 'blocked', size: 'средняя', note: 'Ждёт вашего ответа' },
  { id: 217, title: 'Домен магазина', lane: 'blocked', size: 'лёгкая', note: 'Ждёт вашего действия' },
  { id: 225, title: 'Статус заказа', lane: 'next', size: 'средняя' }, { id: 222, title: 'Новая корзина', lane: 'next', size: 'средняя' },
  { id: 233, title: 'Письмо с чеком', lane: 'next', size: 'лёгкая' }, { id: 211, title: 'Поиск по каталогу', lane: 'done', size: 'сложная' },
  { id: 205, title: 'Крупное фото товара', lane: 'done', size: 'лёгкая' }, { id: 203, title: 'Сортировка по цене', lane: 'done', size: 'лёгкая' },
];
export const runs = [
  { what: 'Чат с PM', state: 'done', at: '14:21', took: '42 с', cost: '0,03 $' }, { what: 'Разработка #214', state: 'live', at: '13:54', took: '38 мин', cost: '1,12 $' },
  { what: 'Проверка PR #231', state: 'fail', at: '13:40', took: '6 мин', cost: '0,20 $', error: 'Не прошли 2 теста фильтра. Разработчик уже исправляет.' },
  { what: 'Планирование', state: 'done', at: '12:05', took: '3 мин', cost: '0,09 $' },
];

/** Chat, oldest first. `card` links to an object of the console. `md` marks light markdown. */
export const chat = [
  { from: 'you', at: '14:18', text: 'Что сейчас в работе и что ждёт моего решения?' },
  { from: 'pm', at: '14:19', took: '42 с', md: true, text: 'Сейчас в работе две задачи:\n\n- **#214 Оплата картой** — готова форма, идут тесты.\n- **#221 Скидка считается дважды** — ищем причину.\n\nДо цели остаётся 7 задач из 18. Больше всего нас держит выбор платёжного провайдера: от него зависят три задачи.', card: { type: 'question', id: 219 } },
  { from: 'you', at: '14:24', text: 'Покажи новую корзину' },
  { from: 'pm', at: '14:25', took: '18 с', text: 'Вот она: итог теперь всегда на экране. Можно утвердить прямо здесь.', card: { type: 'design', id: 'cart' } },
];
export const chatPrompts = ['Что мешает команде?', 'Что будет в следующем спринте?', 'Что покажете на демо?'];
/** What happens after the owner sends a message: real states of the console, in order (timings are for the demo). */
export const chatWait = [
  { state: 'sending', text: 'Отправляем…', ms: 500 }, { state: 'queued', text: 'В очереди. Раннер занят другим заданием, обычно это до минуты.', ms: 1800 },
  { state: 'working', text: 'PM читает проект и пишет ответ', ms: 3200 },
];
export const chatReply = 'Если выберете провайдера А сегодня, оплата будет на демо 1 января. Провайдер Б сдвинет её примерно на две недели.';
export const chatFail = { text: 'PM не ответил: Mac mini не на связи. Сообщение сохранено, ответ придёт, когда раннер вернётся.', action: 'Попробовать снова' };
