import { CHAT_DECISION_KINDS, chatDecisionWordOf } from '@shared/contracts';
import de from './locales/de.json';
import en from './locales/en.json';
import es from './locales/es.json';
import pl from './locales/pl.json';
import ptBr from './locales/pt-BR.json';
import ru from './locales/ru.json';
import uk from './locales/uk.json';

/** A decision card tells the owner which word answers it: in every language it must be one the Worker takes. */
describe('the word a decision card names (#1553 slice 4)', () => {
  it.each(Object.entries({ de, en, es, pl, 'pt-BR': ptBr, ru, uk }))('confirms its kind in %s', (_, copy) => {
    const words = copy.chat.action.decision.word;
    for (const kind of CHAT_DECISION_KINDS) {
      const word = words[kind.slice('decision.'.length) as keyof typeof words];
      expect(chatDecisionWordOf(word.replace('{{key}}', 'TC-12'))).toMatchObject({ kind, key: 'tc-12' });
    }
  });
});
