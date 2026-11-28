//! The search's matcher: forgiving like fzf, and never junk.
//!
//! Case and accents are ignored, and a query's words match in any order, each on its own.
//! Two shapes of text:
//!
//! - A **name** (a task's title, an event's, a project's): a word matches as a piece of the
//!   name, then with one typo against a word, then as letters in order with gaps across the
//!   name ("shplst" finds "Shopping list"). A gappy match starts at a word start and enters
//!   every later word at its start, so letters are never picked at random from a paragraph.
//! - A **long text** (a description, a comment): a word matches as a piece anywhere in the
//!   text, then with one typo against a word of four letters or more, then as letters in
//!   order inside one word that it starts.
//!
//! A word's match has a [`Kind`]; a hit is as good as its worst word, so better matches
//! come first: whole word, start of a word, inside a word, typo, gaps.

use unicode_normalization::char::{decompose_canonical, is_combining_mark};

/// How well one query word matched, best first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    /// The whole word: "milk" in "buy milk".
    Word,
    /// The start of a word: "shop" in "shopping".
    Start,
    /// A piece inside a word: "pping" in "shopping".
    Inside,
    /// One typo against a word: "recieve" for "receive".
    Typo,
    /// Letters in order with gaps: "shplst" for "Shopping list".
    Gaps,
}

/// A text folded for matching: lower case, accents gone, one entry per folded char with the
/// byte range of the source char it came from. A word is a run of letters and digits.
pub struct Prepared {
    chars: Vec<char>,
    /// The source byte range of each folded char; `None` when the text is ASCII and folded
    /// char `i` is source byte `i`.
    spans: Option<Vec<(u32, u32)>>,
}

/// A query: its words, folded.
#[derive(Debug, Clone)]
pub struct Query {
    words: Vec<Vec<char>>,
}

/// A text that matched: its worst word's kind, a score within that kind (higher is better),
/// and the source byte ranges to mark.
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub kind: Kind,
    pub score: i32,
    pub marks: Vec<(usize, usize)>,
    /// For a long text matched with its task's name as context: the name's marks.
    pub name_marks: Vec<(usize, usize)>,
    /// Some words matched only in the name: ranks below every hit wholly in the text.
    pub split: bool,
}

impl Hit {
    /// Sort key: the better hit is smaller.
    pub fn rank(&self) -> (bool, Kind, i32) {
        (self.split, self.kind, -self.score)
    }
}

/// Fold one char: lower case without accents, with a few letters spelled out.
fn fold_char(c: char, out: &mut impl FnMut(char)) {
    if c.is_ascii() {
        out(c.to_ascii_lowercase());
        return;
    }
    match c {
        'ß' => return "ss".chars().for_each(out),
        'æ' | 'Æ' => return "ae".chars().for_each(out),
        'œ' | 'Œ' => return "oe".chars().for_each(out),
        'ø' | 'Ø' => return out('o'),
        'đ' | 'Đ' => return out('d'),
        'ł' | 'Ł' => return out('l'),
        'ı' => return out('i'),
        _ => {}
    }
    decompose_canonical(c, |d| {
        if !is_combining_mark(d) {
            d.to_lowercase().for_each(&mut *out);
        }
    });
}

/// Fold a string the way texts are folded.
pub fn fold(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        fold_char(c, &mut |f| out.push(f));
    }
    out
}

impl Prepared {
    pub fn new(text: &str) -> Self {
        if text.is_ascii() {
            return Prepared { chars: text.bytes().map(|b| b.to_ascii_lowercase() as char).collect(), spans: None };
        }
        let mut chars = Vec::with_capacity(text.len());
        let mut spans = Vec::with_capacity(text.len());
        for (at, c) in text.char_indices() {
            let span = (at as u32, (at + c.len_utf8()) as u32);
            fold_char(c, &mut |f| {
                chars.push(f);
                spans.push(span);
            });
        }
        Prepared { chars, spans: Some(spans) }
    }

    pub fn is_empty(&self) -> bool {
        self.chars.is_empty()
    }

    fn alnum(&self, i: usize) -> bool {
        self.chars[i].is_alphanumeric()
    }

    fn word_start(&self, i: usize) -> bool {
        self.alnum(i) && (i == 0 || !self.alnum(i - 1))
    }

    /// Whether a piece ending before `i` ends a word.
    fn word_end(&self, i: usize) -> bool {
        i == self.chars.len() || !self.alnum(i)
    }

    /// The end of the word at `i`.
    fn end_of_word(&self, mut i: usize) -> usize {
        while i < self.chars.len() && self.alnum(i) {
            i += 1;
        }
        i
    }

    /// Each word's range of folded chars.
    fn words(&self) -> impl Iterator<Item = (usize, usize)> + '_ {
        let mut i = 0;
        std::iter::from_fn(move || {
            while i < self.chars.len() && !self.alnum(i) {
                i += 1;
            }
            if i == self.chars.len() {
                return None;
            }
            let start = i;
            i = self.end_of_word(i);
            Some((start, i))
        })
    }

    fn mark(&self, from: usize, to: usize) -> (usize, usize) {
        match &self.spans {
            Some(spans) => (spans[from].0 as usize, spans[to - 1].1 as usize),
            None => (from, to),
        }
    }

    /// The best occurrence of `w` as a piece of the text.
    fn piece(&self, w: &[char]) -> Option<(Kind, usize)> {
        let n = w.len();
        if n == 0 || n > self.chars.len() {
            return None;
        }
        let mut best: Option<(Kind, usize)> = None;
        for at in 0..=self.chars.len() - n {
            if self.chars[at] != w[0] || self.chars[at..at + n] != *w {
                continue;
            }
            let starts = at == 0 || !self.alnum(at) || !self.alnum(at - 1);
            let kind = match (starts, self.word_end(at + n)) {
                (true, true) => Kind::Word,
                (true, false) => Kind::Start,
                _ => Kind::Inside,
            };
            if best.is_none_or(|(k, _)| kind < k) {
                best = Some((kind, at));
                if kind == Kind::Word {
                    break;
                }
            }
        }
        best
    }

    /// A word of the text that `w` misses by one typo: the same first letter, both four
    /// letters or more.
    fn typo(&self, w: &[char]) -> Option<(usize, usize)> {
        if w.len() < 4 {
            return None;
        }
        self.words().find(|&(s, e)| {
            let word = &self.chars[s..e];
            word.len() >= 4 && word.len().abs_diff(w.len()) <= 1 && word[0] == w[0] && within_one_edit(w, word)
        })
    }

    /// `w`'s letters in order inside one word that it starts.
    fn in_one_word(&self, w: &[char]) -> Option<Vec<usize>> {
        if w.len() < 2 {
            return None;
        }
        self.words().find_map(|(s, e)| {
            let word = &self.chars[s..e];
            if word[0] != w[0] || word.len() < w.len() {
                return None;
            }
            let mut at = Vec::with_capacity(w.len());
            let mut j = 0;
            for &c in w {
                while j < word.len() && word[j] != c {
                    j += 1;
                }
                if j == word.len() {
                    return None;
                }
                at.push(s + j);
                j += 1;
            }
            Some(at)
        })
    }

    /// `w`'s letters in order across the name: from a word start, entering each new word at
    /// its start. Tries each word start for the first letter and keeps the best.
    fn gaps(&self, w: &[char]) -> Option<(i32, Vec<usize>)> {
        if w.len() < 2 {
            return None;
        }
        let mut best: Option<(i32, Vec<usize>)> = None;
        for (s, _) in self.words() {
            if self.chars[s] != w[0] {
                continue;
            }
            let mut at = vec![s];
            for &c in &w[1..] {
                let prev = *at.last().unwrap();
                // In the same word, any letter; past its end, only a word start.
                let mut left_word = false;
                let found = (prev + 1..self.chars.len()).find(|&k| {
                    left_word |= !self.alnum(k);
                    self.chars[k] == c && (!left_word || self.word_start(k))
                });
                match found {
                    Some(k) => at.push(k),
                    None => break,
                }
            }
            if at.len() < w.len() {
                continue;
            }
            // Fewer, longer runs and more word starts score higher.
            let runs = 1 + at.windows(2).filter(|p| p[1] != p[0] + 1).count() as i32;
            let starts = at.iter().filter(|&&k| self.word_start(k)).count() as i32;
            let score = 4 * starts - 6 * runs - (at[at.len() - 1] - at[0]) as i32 / 4;
            if best.as_ref().is_none_or(|(b, _)| score > *b) {
                best = Some((score, at));
            }
        }
        best
    }
}

/// Whether `a` and `b` are at most one insertion, deletion, substitution or swap of two
/// neighbours apart.
fn within_one_edit(a: &[char], b: &[char]) -> bool {
    let p = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    if p == a.len() && p == b.len() {
        return true;
    }
    let (ra, rb) = (&a[p..], &b[p..]);
    match ra.len() as isize - rb.len() as isize {
        0 => ra[1..] == rb[1..] || (ra.len() >= 2 && ra[0] == rb[1] && ra[1] == rb[0] && ra[2..] == rb[2..]),
        1 => ra[1..] == *rb,
        -1 => *ra == rb[1..],
        _ => false,
    }
}

impl Query {
    pub fn new(q: &str) -> Self {
        let words = q
            .split_whitespace()
            .map(|w| fold(w.trim_matches(|c: char| !c.is_alphanumeric())).chars().collect::<Vec<_>>())
            .filter(|w| !w.is_empty())
            .collect();
        Query { words }
    }

    pub fn is_empty(&self) -> bool {
        self.words.is_empty()
    }

    /// Match a name: pieces, typos, then letters in order with gaps.
    pub fn name(&self, p: &Prepared) -> Option<Hit> {
        self.run(p, true)
    }

    /// Match a long text: pieces, typos, then letters in order inside one word.
    pub fn text(&self, p: &Prepared) -> Option<Hit> {
        self.run(p, false)
    }

    /// Match a long text with its task's name as context: every word must match the text
    /// or the name, and at least one the text. A hit wholly inside the text is as
    /// [`Query::text`]'s; a split one ranks below every whole one and carries the name's
    /// marks in `name_marks`. Each word goes to the text when it matches there.
    pub fn text_in(&self, name: &Prepared, p: &Prepared) -> Option<Hit> {
        if self.words.is_empty() || p.is_empty() {
            return None;
        }
        let mut hit = Hit { kind: Kind::Word, score: 0, marks: Vec::new(), name_marks: Vec::new(), split: false };
        let mut in_text = false;
        for w in &self.words {
            let (kind, s) = if let Some(m) = word(w, p, false, &mut hit.marks) {
                in_text = true;
                m
            } else {
                hit.split = true;
                word(w, name, true, &mut hit.name_marks)?
            };
            hit.kind = hit.kind.max(kind);
            hit.score += s;
        }
        if !in_text {
            return None;
        }
        hit.marks.sort_unstable();
        hit.marks.dedup();
        hit.name_marks.sort_unstable();
        hit.name_marks.dedup();
        Some(hit)
    }

    fn run(&self, p: &Prepared, name: bool) -> Option<Hit> {
        if self.words.is_empty() || p.is_empty() {
            return None;
        }
        let mut worst = Kind::Word;
        let mut score = 0;
        let mut marks = Vec::with_capacity(self.words.len());
        for w in &self.words {
            let (kind, s) = word(w, p, name, &mut marks)?;
            worst = worst.max(kind);
            score += s;
        }
        if name {
            // Among names that match alike, the shorter is the closer.
            score -= p.chars.len() as i32 / 8;
        }
        marks.sort_unstable();
        marks.dedup();
        Some(Hit { kind: worst, score, marks, name_marks: Vec::new(), split: false })
    }
}

/// One query word against a name or a long text: its kind and score, its marks pushed.
fn word(w: &[char], p: &Prepared, name: bool, marks: &mut Vec<(usize, usize)>) -> Option<(Kind, i32)> {
    if p.is_empty() {
        return None;
    }
    let n = w.len();
    Some(if let Some((kind, at)) = p.piece(w) {
        marks.push(p.mark(at, at + n));
        // Earlier pieces rank a little higher.
        (kind, 100 - (at as i32).min(1000) / 10)
    } else if let Some((at, end)) = p.typo(w) {
        marks.push(p.mark(at, end));
        (Kind::Typo, 50)
    } else if name {
        let (s, at) = p.gaps(w)?;
        push_runs(p, &at, marks);
        (Kind::Gaps, s)
    } else {
        let at = p.in_one_word(w)?;
        push_runs(p, &at, marks);
        (Kind::Gaps, 0)
    })
}

/// Mark matched positions as runs of neighbours.
fn push_runs(p: &Prepared, at: &[usize], marks: &mut Vec<(usize, usize)>) {
    let mut i = 0;
    while i < at.len() {
        let mut j = i + 1;
        while j < at.len() && at[j] == at[j - 1] + 1 {
            j += 1;
        }
        marks.push(p.mark(at[i], at[j - 1] + 1));
        i = j;
    }
}

/// A description's Markdown as readable text for matching and snippets: an image becomes its
/// alt text (or nothing), a link its text, `data:` URLs and `<img>` tags go, emphasis and
/// line markers go, and runs of white space become one space.
pub fn readable(md: &str) -> String {
    let mut out = String::with_capacity(md.len());
    let b = md.as_bytes();
    let mut i = 0;
    let mut line_start = true;
    while i < b.len() {
        let rest = &md[i..];
        if line_start {
            let trimmed = rest.trim_start_matches([' ', '\t']);
            let skip = rest.len() - trimmed.len();
            let marker = ["- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "- ", "* ", "+ ", "> "]
                .iter()
                .find(|m| trimmed.starts_with(*m))
                .map(|m| m.len())
                .or_else(|| {
                    let h = trimmed.bytes().take_while(|&c| c == b'#').count();
                    (h > 0 && trimmed[h..].starts_with(' ')).then_some(h + 1)
                });
            line_start = false;
            if let Some(m) = marker {
                i += skip + m;
                continue;
            }
        }
        if rest.starts_with("![") || rest.starts_with('[') {
            let open = if rest.starts_with('!') { 2 } else { 1 };
            if let Some((text, used)) = link(&rest[open..]) {
                let alt = text.trim();
                if open == 1 {
                    out.push_str(alt);
                } else if let Some(name) = alt.strip_prefix("emoji:") {
                    out.push(':');
                    out.push_str(name);
                    out.push(':');
                } else if !alt.is_empty() && !alt.eq_ignore_ascii_case("image") {
                    out.push_str(alt);
                }
                i += open + used;
                continue;
            }
        }
        if rest.as_bytes().get(..4).is_some_and(|p| p.eq_ignore_ascii_case(b"<img")) {
            i += rest.find('>').map_or(rest.len(), |e| e + 1);
            continue;
        }
        if rest.starts_with("data:")
            && rest[5..].starts_with(|c: char| c.is_ascii_alphanumeric())
            && !out.ends_with(|c: char| c.is_alphanumeric())
        {
            i += rest.find(|c: char| c.is_whitespace() || c == ')').unwrap_or(rest.len());
            continue;
        }
        // Copy a run of plain text at once; every byte this loop looks at is ASCII.
        let run = rest
            .bytes()
            .position(|c| matches!(c, b'!' | b'[' | b'<' | b'd' | b'*' | b'`' | b'~' | b'_') || c.is_ascii_whitespace())
            .unwrap_or(rest.len());
        if run > 0 {
            out.push_str(&rest[..run]);
            i += run;
            continue;
        }
        let c = rest.chars().next().unwrap();
        match c {
            '*' | '`' | '~' => {}
            '_' if rest.starts_with("__") => i += 1,
            '\n' => {
                line_start = true;
                push_space(&mut out);
            }
            c if c.is_whitespace() => push_space(&mut out),
            c => out.push(c),
        }
        i += c.len_utf8();
    }
    out.trim().to_string()
}

fn push_space(out: &mut String) {
    if !out.is_empty() && !out.ends_with(' ') {
        out.push(' ');
    }
}

/// `text](target)` at the start of `s`: the text, and the bytes used.
fn link(s: &str) -> Option<(&str, usize)> {
    let close = s.find(']')?;
    if s[..close].contains('\n') || !s[close + 1..].starts_with('(') {
        return None;
    }
    let target = &s[close + 2..];
    let end = target.find(')')?;
    Some((&s[..close], close + 2 + end + 1))
}

/// A snippet of `text` around its first mark: about `width` chars, cut at spaces, with an
/// ellipsis where it was cut. Returns the snippet and the marks inside it, in UTF-16 units
/// (what the browser's strings count).
pub fn snippet(text: &str, marks: &[(usize, usize)], width: usize) -> (String, Vec<[u32; 2]>) {
    // Anchor on the mark that brings the most marks into view (the query's words, together).
    let span = text.len().min(width * 2);
    let first = marks
        .iter()
        .map(|m| m.0)
        .max_by_key(|&a| (marks.iter().filter(|m| m.0 >= a && m.1 <= a + span).count(), std::cmp::Reverse(a)))
        .unwrap_or(0);
    let lead = width / 3;
    // Back up `lead` chars from the first mark, then forward to a space.
    let mut start = text[..first].char_indices().rev().nth(lead.saturating_sub(1)).map_or(0, |(i, _)| i);
    if start > 0 {
        start = text[start..first].find(' ').map_or(start, |s| start + s + 1);
    }
    let mut end = text[start..].char_indices().nth(width).map_or(text.len(), |(i, _)| start + i);
    if end < text.len() {
        end = text[first.max(start)..end].rfind(' ').map_or(end, |s| first.max(start) + s);
        let last_mark_end = marks.iter().filter(|m| m.0 < end).map(|m| m.1).max().unwrap_or(end);
        end = end.max(last_mark_end.min(text.len()));
    }
    let mut out = String::new();
    let mut offset = 0u32;
    if start > 0 {
        out.push('…');
        offset = 1;
    }
    out.push_str(&text[start..end]);
    if end < text.len() {
        out.push('…');
    }
    let u16_at = |b: usize| offset + text[start..b].encode_utf16().count() as u32;
    let inside = marks.iter().filter(|m| m.0 >= start && m.1 <= end).map(|m| [u16_at(m.0), u16_at(m.1)]).collect();
    (out, inside)
}

/// Marks of a whole string in UTF-16 units.
pub fn marks_u16(text: &str, marks: &[(usize, usize)]) -> Vec<[u32; 2]> {
    let at = |b: usize| text[..b].encode_utf16().count() as u32;
    marks.iter().map(|m| [at(m.0), at(m.1)]).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(q: &str, t: &str) -> Option<Hit> {
        Query::new(q).name(&Prepared::new(t))
    }
    fn text(q: &str, t: &str) -> Option<Hit> {
        Query::new(q).text(&Prepared::new(t))
    }
    fn marked(t: &str, h: &Hit) -> Vec<String> {
        h.marks.iter().map(|&(a, b)| t[a..b].to_string()).collect()
    }

    const PARA: &str = "We talked about the plan for next week and agreed on the order of things to do before the \
                        trip. Then we went over the budget once more, line by line, and nobody was happy. ";

    /// (query, text, is it a name?, the kind it matches as, or None for no match)
    #[test]
    fn the_table() {
        let long = format!("{PARA}{PARA}Remember the milk.");
        let rows: &[(&str, &str, bool, Option<Kind>)] = &[
            // Names: pieces anywhere, any word order, every word must match.
            ("milk", "Buy milk", true, Some(Kind::Word)),
            ("gallery", "Write the invitations for the opening of the gallery", true, Some(Kind::Word)),
            ("shop", "Shopping list", true, Some(Kind::Start)),
            ("ping", "Shopping list", true, Some(Kind::Inside)),
            ("list shopping", "Shopping list", true, Some(Kind::Word)),
            ("list bread", "Shopping list", true, None),
            // Case and accents.
            ("CAFE", "Café opening", true, Some(Kind::Word)),
            ("café", "CAFE opening", true, Some(Kind::Word)),
            ("strasse", "Hauptstraße 5", true, Some(Kind::Inside)),
            // One typo, words of four letters or more.
            ("shoping", "Shopping list", true, Some(Kind::Typo)),
            ("recieve", "Receive the parcel", true, Some(Kind::Typo)),
            ("shoppping", "Shopping list", true, Some(Kind::Typo)),
            ("mlik", "Buy milk", true, Some(Kind::Typo)),
            ("bxy", "Buy milk", true, None),
            ("xilk", "Buy milk", true, None),
            // Gaps, in a name only, from word starts.
            ("shplst", "Shopping list", true, Some(Kind::Gaps)),
            ("gol", "Gallery opening list", true, Some(Kind::Gaps)),
            ("hpp", "Shopping list", true, None),
            ("mlk", "Make lists, keep calm", true, Some(Kind::Gaps)),
            ("mlk", "the email kit", true, None),
            // Long text: a piece anywhere, however deep.
            ("milk", &long, false, Some(Kind::Word)),
            ("budg", &long, false, Some(Kind::Start)),
            ("remember milk", &long, false, Some(Kind::Word)),
            ("recieve", "Did you receive it?", false, Some(Kind::Typo)),
            ("mlik", &long, false, Some(Kind::Typo)),
            // Letters in order inside one word that they start; never scattered.
            ("bdgt", &long, false, Some(Kind::Gaps)),
            ("mlk", &long, false, Some(Kind::Gaps)),
            ("mbt", &long, false, None),
            ("shplst", &long, false, None),
            ("twpn", &long, false, None),
            ("milk", "", false, None),
            ("", "Buy milk", true, None),
        ];
        for (q, t, is_name, want) in rows {
            let got = if *is_name { name(q, t) } else { text(q, t) };
            assert_eq!(got.as_ref().map(|h| h.kind), *want, "{q:?} in {:?}", &t[..t.len().min(60)]);
        }
    }

    /// (query, name, text, matches?, split?): the name is context for its text.
    #[test]
    fn the_name_is_context_for_the_text() {
        let rows: &[(&str, &str, &str, Option<bool>)] = &[
            ("shopping milk", "Shopping list", "Bread, eggs and oat milk.", Some(true)),
            ("kitchen invoice", "Kitchen renovation", "The invoice came today.", Some(true)),
            ("kitchn invoice", "Kitchen renovation", "The invoice came today.", Some(true)),
            ("invoice milk", "Shopping list", "The invoice and the milk.", Some(false)),
            // At least one word in the text; every word somewhere.
            ("shopping list", "Shopping list", "Bread, eggs and oat milk.", None),
            ("shopping cheese", "Shopping list", "Bread, eggs and oat milk.", None),
            ("milk", "Shopping list", "Bread, eggs and oat milk.", Some(false)),
        ];
        for (q, n, t, want) in rows {
            let got = Query::new(q).text_in(&Prepared::new(n), &Prepared::new(t));
            assert_eq!(got.as_ref().map(|h| h.split), *want, "{q:?} in {n:?} / {t:?}");
        }
        let h =
            Query::new("shopping milk").text_in(&Prepared::new("Shopping list"), &Prepared::new("oat milk")).unwrap();
        assert_eq!((h.name_marks, h.marks), (vec![(0, 8)], vec![(4, 8)]));
        // A split hit ranks below a whole one, even a worse whole one.
        let whole = Query::new("shopping mlik").text_in(&Prepared::new("x"), &Prepared::new("shopping: milk")).unwrap();
        let split = Query::new("shopping milk").text_in(&Prepared::new("Shopping"), &Prepared::new("milk")).unwrap();
        assert!(whole.rank() < split.rank(), "{whole:?} {split:?}");
    }

    #[test]
    fn better_matches_come_first() {
        let t = "Shopping list";
        let order = ["shopping", "shop", "ping", "shoping", "shplst"];
        let ranks: Vec<_> = order.iter().map(|q| name(q, t).unwrap().rank()).collect();
        for w in ranks.windows(2) {
            assert!(w[0] < w[1], "{ranks:?}");
        }
        // Alike matches: the shorter name first.
        assert!(name("milk", "Milk").unwrap().rank() < name("milk", "Milk for the neighbours' cat").unwrap().rank());
    }

    #[test]
    fn marks_point_at_the_source() {
        let t = "Shopping list";
        assert_eq!(marked(t, &name("shplst", t).unwrap()), ["Sh", "p", "l", "st"]);
        let t = "Café Noël";
        assert_eq!(marked(t, &name("noel", t).unwrap()), ["Noël"]);
        assert_eq!(marks_u16("🎉 Noël", &name("noel", "🎉 Noël").unwrap().marks), vec![[3, 7]]);
        let t = "Hauptstraße";
        assert_eq!(marked(t, &name("strasse", t).unwrap()), ["straße"]);
    }

    #[test]
    fn readable_markdown() {
        let md =
            "# Plan\n\n- [ ] buy **milk**\n![image](/files/12)\n![](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg)\n\
                  See [the doc](https://x.test/a) and data:image/png;base64,QUFBQUFB here.\n\
                  <img src=\"/files/3\"> ![emoji:party](custom-emoji) `code` __bold__";
        assert_eq!(readable(md), "Plan buy milk See the doc and here. :party: code bold");
        assert_eq!(readable("Café\n\n> Noël <IMG src=x>ü"), "Café Noël ü");
        assert_eq!(readable("metadata:x and data: none"), "metadata:x and data: none");
        // Nothing in a data: URL or an image's path is matched.
        let r = readable(md);
        for q in ["ivbor", "base64", "files", "png", "qufb", "custom"] {
            assert!(text(q, &r).is_none(), "{q}");
        }
    }

    #[test]
    fn snippets_sit_around_the_match() {
        let long = format!("{PARA}{PARA}Remember the milk, then go.");
        let h = text("milk", &long).unwrap();
        let (s, m) = snippet(&long, &h.marks, 80);
        assert!(s.starts_with('…') && s.contains("milk"), "{s}");
        let u: Vec<u16> = s.encode_utf16().collect();
        assert_eq!(String::from_utf16(&u[m[0][0] as usize..m[0][1] as usize]).unwrap(), "milk");
        assert!(s.chars().count() <= 84, "{s}");
        // Several words: the window that shows most of them.
        let t = format!("Milk. {PARA}{PARA}A walrus and a pelican together.");
        let h = text("walrus pelican milk", &t).unwrap();
        let (s, m) = snippet(&t, &h.marks, 80);
        assert!(s.contains("walrus and a pelican"), "{s}");
        assert_eq!(m.len(), 2, "{s}");
        // A short text is whole, with no ellipsis.
        let (s, m) = snippet("buy milk", &[(4, 8)], 80);
        assert_eq!((s.as_str(), m), ("buy milk", vec![[4, 8]]));
    }
}
