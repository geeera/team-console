# env review (pl)

Keys: 121; fixes: 12

- `console.lead`: Sekrety i zmienne samej konsoli: Workery, GitHub, uruchomienie lokalne. Konsola nie pokazuje ani nie przechowuje wartości. → Sekrety i zmienne samej konsoli: workery, GitHub, uruchomienie lokalne. Konsola nie pokazuje ani nie przechowuje wartości.
- `console.sub`: {{env}} · Workery, GitHub, uruchomienie lokalne → {{env}} · workery, GitHub, uruchomienie lokalne
- `group.github-vars.hint`: Sprawdzono na Workerze: wartość dotarła do niego z ostatnim wdrożeniem. → Sprawdzono na workerze: wartość dotarła do niego z ostatnim wdrożeniem.
- `sum.other`: To konsola {{this}}. To, co ustawiono w {{env}}, widać w konsoli {{env}} albo po poleceniu na komputerze: → To konsola {{this}}. To, co ustawiono w {{env}}, widać w konsoli {{env}} albo za pomocą polecenia na komputerze:
- `sum.unseen.one`: Konsola nie widzi stąd jeszcze {{n}} ustawienia — sprawdza je setup: → Konsola nie widzi stąd {{n}} kolejnego ustawienia — sprawdza je setup:
- `sum.unseen.few`: Konsola nie widzi stąd jeszcze {{n}} ustawień — sprawdza je setup: → Konsola nie widzi stąd {{n}} kolejnych ustawień — sprawdza je setup:
- `sum.unseen.many`: Konsola nie widzi stąd jeszcze {{n}} ustawień — sprawdza je setup: → Konsola nie widzi stąd {{n}} kolejnych ustawień — sprawdza je setup:
- `sum.unseen.other`: Konsola nie widzi stąd jeszcze {{n}} ustawienia — sprawdza je setup: → Konsola nie widzi stąd {{n}} kolejnego ustawienia — sprawdza je setup:
- `err.forbidden.body`: To logowanie nie zostało wykonane w imieniu zalogowanej osoby, dlatego nic nie jest pokazane. → To logowanie nie jest wykonane na własne konto, dlatego nic nie jest pokazane.
- `g.howBody`: Na komputerze, w folderze repozytorium. setup zapyta o wartość z ukrytym wpisywaniem i sam sprawdzi, czy została zapisana: → Na komputerze, w folderze repozytorium. setup poprosi o wartość w polu z ukrytym wpisem i sam sprawdzi, czy została zapisana:
- `g.whereApp`: Nic nie trzeba pobierać ręcznie: setup tworzy GitHub App tego środowiska i sam umieszcza wartość na miejscu. Wymagane jest tylko potwierdzenie utworzenia aplikacji na GitHub. → Nic nie trzeba pobierać ręcznie: setup tworzy GitHub App tego środowiska i sam umieszcza wartość na miejscu. Wymagane jest tylko potwierdzenie utworzenia aplikacji na GitHubie.
- `g.notFound.body`: Możliwe, że usunięto je z listy albo jest potrzebne w innym środowisku. → Możliwe, że usunięto je z listy albo należy do innego środowiska.

Reasons: workers lower-cased mid-sentence per glossary; sum.other idiom; sum.unseen «jeszcze» read as «yet», now «kolejnego/kolejnych»; err.forbidden.body mistranslated «not signed in as you»; g.howBody «ukryte wpisywanie» calque; GitHub declined; g.notFound.body «belongs to».

Checked OK: plural forms after {{n}} (genitive sg/pl correct in all groups), «Uruchom teraz» matches glossary, project.none still means nothing is missing in {{list}}, «Worker webhooków (hooks)» kept, sum.other {{this}} works as «konsola {{this}}».

Open questions:
1. Capital «Worker» (Cloudflare product term) vs glossary lower-case rule: lower-cased only in running text; labels keep capital at start.
2. project.none + list.local: if {{list}} items carry no preposition, «na komputerze» after a colon is the only form that works; confirm list format.
3. list.and is « or » in en but « i » in ru/pl; pl «i» is fine after a negation, kept.
4. st.set «Ustawione» is 3x «Set» (chip width); «Jest» is a shorter option.
5. err.forbidden.body source meaning («sign-in not as you») is unclear; confirm intended cause.
