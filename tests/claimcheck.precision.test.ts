// Firm claim check, precision: real sentences of the 3-7 Dec 2026 owner sessions. Each false-positive
// pattern of the replay (the verb "работает", relayed reviews, unseen evidence, doc edits, relayed agent
// reports) stays quiet; the true positives still get the note.
import { describe, expect, it } from 'vitest';

import { claimNote, newClaimTrack, noteToolCall, type ClaimTrack } from '../hooks/lib/claimcheck.ts';
import { isHedged, opensWithReport } from '../hooks/lib/claimrelay.ts';
import { verifyClaim } from '../hooks/lib/claimverify.ts';

type Call = [string, Record<string, unknown>, string, boolean?];

function track(...calls: Call[]): ClaimTrack {
  const t = newClaimTrack();
  for (const [tool, input, result, failed] of calls) noteToolCall(t, tool, input, result, failed);
  return t;
}
const EDIT: Call = ['Edit', { file_path: '/p/ui/index.html' }, 'ok'];

describe('verifyClaim: the verb "работает" is no claim', () => {
  it.each([
    'Сейчас работают пять агентов.',
    'Агенты ещё работают.',
    'Старые чаты работают на прежней версии мода.',
    'В приложении работает агент целей, он закончит через час.',
    'Сессия ещё работает.',
    '**Как это работает.** Ты спрашиваешь «Что обожает X?», а модель знает только «X любит чай».',
    'После этого круга я обновлю базу, на которой он работает.',
    'Помощники сейчас не работают: жду вашего решения.',
  ])('%s', (sentence) => {
    expect(verifyClaim(sentence)).toBeUndefined();
  });

  it('counts its clear claim forms', () => {
    expect(verifyClaim('Всё работает.')).toBeDefined();
    expect(verifyClaim('Экспорт работает корректно.')).toBeDefined();
    expect(verifyClaim('Кнопка работает как нужно.')).toBeDefined();
    expect(verifyClaim('Теперь вход работает в приложении.')?.live).toBe(false);
    expect(verifyClaim('Загрузка теперь работает.')).toBeDefined();
    expect(verifyClaim('Кнопка работает.')).toBeDefined();
    expect(verifyClaim('Импорт заработал.')).toBeDefined();
    expect(verifyClaim('It works now.')).toBeDefined();
  });
});

describe('verifyClaim: a review relayed from another agent is no claim', () => {
  it.each([
    'Fable проверил план и согласен с ним.',
    'Агент проверил обе ветки, конфликтов нет.',
    'Субагент экзамена проверил все 79 сценариев.',
    'План проверен советником.',
    'The reviewer verified the migration.',
    'Verified by the advisor.',
  ])('%s', (sentence) => {
    expect(verifyClaim(sentence)).toBeUndefined();
  });

  it('keeps the agent own claim next to a named agent', () => {
    expect(verifyClaim('Агент закончил, и я сам проверил его ветку.')).toBeDefined();
    expect(verifyClaim('Я проверил агентов: все три закончили.')).toBeDefined();
  });

  it('skips a heading that introduces a list', () => {
    expect(verifyClaim('**Что я проверил:**')).toBeUndefined();
  });
});

describe('claimNote: true positives still fire', () => {
  it('a live claim after a code edit with no look', () => {
    const t = track(['Bash', { command: 'npx vitest run' }, 'ok'], ['Bash', { command: 'cd /p && git merge --no-ff feat/board' }, 'ok']);
    const note = claimNote(t, 'Доска и панель проверены только тестами, в браузере я их ещё не открывал.');
    expect(note).toContain('<claim-note>Not verified');
  });

  it('"Проверил." after an unverified code edit', () => {
    expect(claimNote(track(EDIT), 'Проверил.')).toContain('<claim-note>Not verified');
  });

  it('"Сервер отвечает: я проверил..." after an edit with nothing run', () => {
    const t = track(['Read', { file_path: '/p/a.ts' }, 'x'], EDIT);
    expect(claimNote(t, 'Сервер отвечает: я проверил на вопросе «Что любит Мурзик?».')).toContain('Not verified');
  });

  it('a failed probe backs nothing', () => {
    const t = track(EDIT, ['Bash', { command: 'curl -s localhost:3000/api' }, 'Exit code 7']);
    expect(claimNote(t, 'Проверил.')).toContain('Not verified');
  });
});

describe('claimNote: unseen evidence backs a plain claim', () => {
  it.each<[string, Call]>([
    ['curl', ['Bash', { command: 'curl -s localhost:3000/health' }, '{"ok":true}']],
    ['ffprobe', ['Bash', { command: 'ffprobe -v error -show_entries format=duration out.mp4' }, 'duration=12.0']],
    ['wc', ['Bash', { command: 'wc -l data/out.csv' }, '120 data/out.csv']],
    ['sqlite3', ['Bash', { command: 'sqlite3 db.sqlite "select count(*) from facts"' }, '42']],
    ['node', ['Bash', { command: 'node scripts/probe.mjs' }, 'ok']],
    ['My Simple Shell run', ['mcp__my-simple-shell__start_run', { command: 'node probe.mjs' }, '{"state":"succeeded","exitCode":0}']],
    ['mcp-recipes run', ['mcp__mcp-recipes__run', { recipe: 'my-simple-shell/run', args: { command: 'npm test' } }, '{"state":"succeeded","exitCode":0}']],
    ['other MCP tool', ['mcp__fastdev__project_status', { id: 3 }, '{"state":"ok"}']],
    ['image read', ['Read', { file_path: '/p/shots/frame.png' }, '[image]']],
  ])('%s', (_name, call) => {
    expect(claimNote(track(EDIT, call), 'Я проверил размер и длительность файлов.')).toBeUndefined();
  });

  it('a live claim still needs a look: a probe or a run is not enough', () => {
    const t = track(EDIT, ['Bash', { command: 'curl -s localhost:3000' }, '<html>']);
    expect(claimNote(t, 'Проверено в живом приложении.')).toContain('Not verified');
    expect(claimNote(track(EDIT, ['Read', { file_path: '/p/shot.webp' }, '[image]']), 'Проверено в браузере.')).toBeUndefined();
  });

  it('corpags and memory calls are no evidence', () => {
    const t = track(EDIT, ['mcp__corpags__consult', {}, '{}'], ['mcp__mnema-memory__recall', {}, '{}']);
    expect(claimNote(t, 'Проверил.')).toContain('Not verified');
  });
});

describe('claimNote: doc and scratch edits arm no claim', () => {
  it.each(['/p/README.md', '/p/notes.txt', '/p/config.json', '/p/Cargo.toml', '/p/ci.yml', '/u/.claude/memory/x.ts', '/tmp/s/scratchpad/a.mjs', '/p/briefs/b.ts', '/p/docs/a.ts', '/p/data/agent/key'])(
    '%s',
    (path) => {
      expect(claimNote(track(['Write', { file_path: path }, 'ok']), 'Проверил.')).toBeUndefined();
    },
  );
});

describe('claimNote: relayed reports and hedged answers', () => {
  it('an answer that opens with another agent report gets no pass note', () => {
    const t = track(['Bash', { command: 'git merge --no-edit worktree-agent-a1' }, 'ok']);
    expect(claimNote(t, 'D готов: тесты и clippy прошли. Жду B, C и E.')).toBeUndefined();
    expect(claimNote(t, 'Агент-маршрутизатор закончил: ветка `wt/talk`. Проверки зелёные (382 модульных).')).toBeUndefined();
    expect(claimNote(t, 'Все 152 теста проходят.')).toContain('This answer says the checks pass');
  });

  it('knows a report opener', () => {
    expect(opensWithReport('W3 (экраны renewals) готов, его тесты проходят.')).toBe(true);
    expect(opensWithReport('Первый отчёт агента-генератора: данные построены.')).toBe(true);
    expect(opensWithReport('В ветке фабрики готовы 44 части из 48.')).toBe(false);
    expect(opensWithReport('Готово, тесты проходят.')).toBe(false);
  });

  it('an answer that names what it did not check gets no note', () => {
    expect(isHedged('Это я проверил по коду, без запуска.')).toBe(true);
    expect(claimNote(track(EDIT), 'Это я проверил по коду, без запуска.')).toBeUndefined();
  });
});
