import { segments, type Mark } from '../../lib/search.pure';

/** Text with the search's matched letters marked (`g-match`). */
export default function Marked({ text, marks }: { text: string; marks?: Mark[] | null }) {
  return (
    <>
      {segments(text, marks).map((s, i) =>
        s.hit ? (
          <mark key={i} className="g-match">
            {s.text}
          </mark>
        ) : (
          <span key={i}>{s.text}</span>
        )
      )}
    </>
  );
}
