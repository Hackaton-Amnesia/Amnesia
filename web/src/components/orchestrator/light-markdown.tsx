import { Fragment, type ReactNode } from 'react';

// Rendu Markdown minimal et sûr pour les réponses de l'orchestrateur : **gras**, *italique*, `code`, retours à
// la ligne, listes « - » / « * ». Tout le reste reste du texte brut (pas de HTML injecté).

function inline(text: string, keyPrefix: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/g).map((part, i) => {
    const key = `${keyPrefix}-${i}`;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4)
      return (
        <strong key={key} className="font-semibold text-primary">
          {part.slice(2, -2)}
        </strong>
      );
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2)
      return <em key={key}>{part.slice(1, -1)}</em>;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2)
      return (
        <code key={key} className="font-mono text-[0.92em]">
          {part.slice(1, -1)}
        </code>
      );
    return <Fragment key={key}>{part}</Fragment>;
  });
}

type Block = { kind: 'p'; lines: string[] } | { kind: 'ul'; items: string[] };

function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    const last = blocks.at(-1);
    if (item) {
      if (last?.kind === 'ul') last.items.push(item[1]);
      else blocks.push({ kind: 'ul', items: [item[1]] });
    } else if (!line.trim()) {
      blocks.push({ kind: 'p', lines: [] });
    } else if (last?.kind === 'p') {
      last.lines.push(line.replace(/^#+\s*/, ''));
    } else {
      blocks.push({ kind: 'p', lines: [line.replace(/^#+\s*/, '')] });
    }
  }
  return blocks.filter((b) => (b.kind === 'p' ? b.lines.length > 0 : b.items.length > 0));
}

export function LightMarkdown({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2">
      {toBlocks(text).map((block, b) =>
        block.kind === 'ul' ? (
          <ul key={b} className="flex list-disc flex-col gap-0.5 pl-5">
            {block.items.map((it, i) => (
              <li key={i}>{inline(it, `${b}-${i}`)}</li>
            ))}
          </ul>
        ) : (
          <p key={b}>
            {block.lines.map((l, i) => (
              <Fragment key={i}>
                {i > 0 && <br />}
                {inline(l, `${b}-${i}`)}
              </Fragment>
            ))}
          </p>
        ),
      )}
    </div>
  );
}
