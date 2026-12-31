# UX spec — files in chat, tasks and comments (#1555)

## One control, three places

`AttachField` wraps a text field in the new-task sheet, the comment box and (slice 4) the chat composer. It holds a paperclip
button, the list of files and the drop area. Behaviour and copy are the same everywhere.

| Way in | Desktop | Phone |
| ------ | ------- | ----- |
| Paste | ⌘V in the text field: files are attached, text pastes as usual; if the clipboard has both, both are used | the same, from the system menu |
| Drag and drop | anywhere over the form; the form shows «Отпустите, чтобы прикрепить». A drop elsewhere on the page never opens the file | — |
| Picker | the paperclip opens the system file dialog, several files at once | the paperclip opens the system menu: gallery, camera, files |

The input has no `accept` filter, so any file can be chosen and iOS offers all three sources. A pasted image without a name is
called «Снимок экрана 23.12.2026 14-05.png».

## Flow

1. Upload starts at once, so Send is usually instant. A row appears for each file, in the order added.
2. Send waits for uploads: the button reads «Отправим после загрузки» and the message goes when the last file is ready. A
   failed file blocks sending until it is retried or removed.
3. After sending, the list clears and focus returns to the text field. Files alone are enough to send in chat and comments; a
   task still needs its title. While a new task waits for its files or is being sent, its project cannot be changed.
4. The draft text survives a reload as today. Uploads do not: the empty list says nothing, and the unsent files are removed
   within a day.

## A file row

Type icon, name (cut in the middle so the extension stays), size, state, one action. An image's thumbnail replaces the icon once
the file is ready: it is drawn from the console's own address, so the page's security policy needs no `blob:` source.

| State | Shown | Action |
| ----- | ----- | ------ |
| Waiting | «В очереди» | Remove |
| Uploading | bar and «42 %» | Cancel |
| Checking | «Проверяем» | — |
| Frames of a video | «Готовим кадры» | Remove |
| Ready | size | Remove |
| Ready, without frames | «Кадры не получились» or «Загрузились не все кадры» | Retry (only after a lost connection), Remove |
| Failed: network | «Связь прервалась» | Retry (continues from the last finished part), Remove |
| Failed: other | the reason below | Remove |

Under the rows, while a video is attached: «Команда увидит кадры из видео, но не услышит звук. Напишите, что в нём важно». If
one has no frames: «Кадры из видео не получились, поэтому команда его не увидит. Напишите, что в нём важно, или приложите
снимки экрана». Neither holds the message back.

On the phone the rows sit above the text field in one column; past three they scroll inside their own area so the field and
Send stay visible above the keyboard. Buttons are at least 44 px.

## Reasons

- «Файл больше 200 МБ. Сожмите его или пришлите часть»
- «За один раз можно прикрепить не больше 10 файлов»
- «Хранилище заполнено: занято 2 ГБ из 2 ГБ. Удалите ненужные файлы»
- «Файл пустой»
- «Слишком много загрузок подряд. Попробуйте через 12 мин»
- «На сегодня лимит загрузок исчерпан. Попробуйте завтра» (the daily budget; viewing says «Файлы сегодня больше
  не открываются: исчерпан дневной лимит»)
- «Не удалось проверить файл. Загрузите его ещё раз»
- «Не удалось убрать из фото данные о месте съёмки, поэтому мы его не отправили. Сохраните фото заново, например в PNG»
  (a JPEG that is damaged or cut short)
- «Фото больше 50 МБ: браузер не может убрать из него данные о месте съёмки, поэтому мы его не отправили. Уменьшите фото»
  (JPEG only)
- Offline: rows wait, with «Нет сети. Загрузка продолжится, когда связь вернётся».

A folder dropped by mistake: «Папку прикрепить нельзя. Выберите файлы».

## After sending

- Files keep the order they were attached in.
- Images: a grid of thumbnails, at most two rows, then «Ещё 4». A tap opens a full-size viewer (the kit `Sheet`, `size: 'full'`)
  with arrows, swipe, zoom, download and close.
- Video: its first frame with a play button, or a plain tile with its name and size; it plays in the viewer, never by itself.
- Everything else: a row with icon, name, type and size. A tap downloads it; nothing opens in the console.
- Delete is in the viewer and the row's menu, for the owner, behind a confirm: «Удалить файл? Команда больше не сможет его
  открыть. Восстановить файл нельзя».
- Deleted: «Файл удалён». Expired: «Файл удалён: истёк срок хранения». Failed to load: «Не удалось показать» with Retry.
- Members see and download files; they get no attach or delete control.

## Accessibility

The paperclip is a button named «Прикрепить файлы»; drag and drop and paste are extras, never the only way. One polite live
region announces «Прикреплено файлов: 3», each finished or failed file once (those close together in one message), and never percentages. Progress is a real
`progressbar`. Removing a row moves focus to the next row, or to the paperclip; «Ещё 4» moves it to the first
picture it hid; closing the viewer or the delete confirm returns it to what opened it, or to the line of a file deleted there. Images take their file name as alternative
text. Motion respects reduced-motion.

## Loading

The control is small; the viewer, thumbnails and frame maker load only when first needed, so the initial bundle does not grow.
