'use strict';
// The image designs Chris approved on 22 Dec 2026 ("Engine image ideas"):
// one template, "cgo", with a layout per kind of post. Headlines in Roboto
// Serif, Brand Blue / ink / two soft pales (never pure white grounds), square
// buttons, a small full-colour or white logo on every card, photographs first.
//
// The same file runs in two places: the desk draws with it (window.CGCards),
// and the server checks every card the morning run writes with it, so a card
// with an empty field, tiny text or an off-brand colour never reaches review.
//
// Everything is laid out on a 540-wide page (675 tall, or 960 for a Story) and
// scaled up to the canvas.
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.CGCards = make();
})(typeof self !== 'undefined' ? self : this, function () {
  const BLUE = '#4285F4', INK = '#15181D', LIGHT = '#F4F7FB', PAPER = '#E6ECF3', TINT = '#CFDDF3';
  const GROUNDS = {
    blue: { bg: BLUE, fg: LIGHT, mu: LIGHT, neg: true, btn: 'pale', num: '#fff' },
    ink: { bg: INK, fg: '#F1F4F8', mu: '#C2C9D2', neg: true, btn: 'solid', num: '#7FB0FF' },
    paper: { bg: PAPER, fg: INK, mu: '#454A50', neg: false, btn: 'solid', num: '#2B6BDB' },
    tint: { bg: TINT, fg: INK, mu: '#3C4249', neg: false, btn: 'dark', num: '#2B6BDB' },
  };
  const PHOTO = { bg: INK, fg: LIGHT, mu: '#DCE2E9', neg: true, btn: 'solid', num: '#fff' }; // words over a picture
  const SERIF = '"Roboto Serif",Georgia,serif', SANS = 'Roboto,Arial,sans-serif', NEWS = 'Newsreader,Georgia,serif';

  // Every layout: what it is for, the fields it reads (the editor shows these),
  // the ones it can't do without, how long its headline may be, its ground.
  const LAYOUTS = {
    full: { name: 'Full photo', use: 'the everyday card, stories, people, petitions', fields: ['label', 'headline', 'sub', 'name', 'role', 'button'], need: ['headline', 'photo'], max: 105 },
    split: { name: 'Photo above, words below', use: 'news, updates, a face with a story', fields: ['label', 'headline', 'sub', 'name', 'role', 'button'], need: ['headline', 'photo'], max: 110, ground: 'ink' },
    top: { name: 'Words above, photo below', use: 'on the ground, invitations, quotes about a place', fields: ['label', 'headline', 'sub', 'name', 'role', 'button'], need: ['headline', 'photo'], max: 100, ground: 'blue' },
    side: { name: 'Photo down one side', use: 'a person speaking, a quote with a portrait', fields: ['label', 'headline', 'sub', 'name', 'role', 'button'], need: ['headline', 'photo'], max: 110, ground: 'ink' },
    inset: { name: 'Framed photo', use: 'gentle stories, thank-yous, family', fields: ['headline', 'sub', 'name', 'role', 'button'], need: ['headline', 'photo'], max: 100, ground: 'tint' },
    band: { name: 'Blue band over a photo', use: 'a short quote from someone in the picture', fields: ['headline', 'sub', 'name', 'role', 'button'], need: ['headline', 'photo'], max: 90, ground: 'blue' },
    frame: { name: 'Picture in a blue frame', use: 'a strong photograph that needs one line', fields: ['headline', 'button'], need: ['headline', 'photo'], max: 70, ground: 'blue' },
    trio: { name: 'Three photos', use: 'a delivery or event told in pictures', fields: ['headline', 'sub', 'button'], need: ['headline', 'photo', 'photo2', 'photo3'], max: 90, ground: 'blue' },
    type: { name: 'Words only', use: 'a question, a principle, a quote or a prayer with no fitting photo', fields: ['label', 'headline', 'sub', 'name', 'role', 'button'], need: ['headline'], max: 130, ground: 'blue' },
    big: { name: 'Big number', use: 'milestones, votes, money, sentences', fields: ['label', 'number', 'headline', 'sub', 'button'], need: ['number', 'headline'], max: 110, ground: 'blue' },
    prog: { name: 'Progress bar', use: 'signatures against a goal', fields: ['number', 'goal', 'headline', 'sub', 'button'], need: ['number', 'goal', 'headline', 'photo'], max: 90, ground: 'ink' },
    date: { name: 'Date block', use: 'deadlines, votes, events', fields: ['day', 'month', 'time', 'headline', 'sub', 'button'], need: ['day', 'month', 'headline'], max: 90, ground: 'paper' },
    list: { name: 'List', use: 'three to five points, dates or steps', fields: ['headline', 'items', 'sub', 'button'], need: ['headline', 'items'], max: 70, ground: 'paper' },
    line: { name: 'Timeline', use: 'how we got here, where a Bill is', fields: ['headline', 'items', 'button'], need: ['headline', 'items'], max: 70, ground: 'ink' },
    bars: { name: 'Bars', use: 'two to five amounts, to scale', fields: ['headline', 'items', 'sub', 'button'], need: ['headline', 'items'], max: 80, ground: 'paper' },
    dots: { name: 'To-scale squares', use: 'x out of y', fields: ['headline', 'number', 'goal', 'sub', 'button'], need: ['headline', 'number', 'goal'], max: 90, ground: 'paper' },
    duo: { name: 'Two halves', use: 'then and now, what they said and did', fields: ['first', 'second', 'headline'], need: ['first', 'second'], max: 60, ground: 'blue' },
    cols: { name: 'Side by side', use: 'compare two cases, two laws, two people', fields: ['first', 'firstText', 'second', 'secondText', 'headline'], need: ['first', 'second', 'headline'], max: 70, ground: 'paper' },
    article: { name: 'Newspaper headline', use: 'a real headline from a real outlet, reset', fields: ['outlet', 'dated', 'headline', 'sub', 'button'], need: ['outlet', 'dated', 'headline'], max: 130, ground: 'paper' },
    page: { name: 'Real front page', use: 'a photograph of the actual page, credited', fields: ['headline', 'sub', 'outlet', 'dated', 'button'], need: ['headline', 'page', 'outlet', 'dated'], max: 90, ground: 'blue' },
    sheet: { name: 'Petition sheet', use: 'social proof: the line waiting for your name', fields: ['headline', 'items', 'number', 'signText', 'button'], need: ['headline', 'items', 'number'], max: 80, ground: 'tint' },
    seats: { name: 'Stadium seats', use: 'social proof: a count people can picture, against a real ground they know (stadium photo)', fields: ['number', 'headline', 'button'], need: ['number', 'headline'], max: 80, ground: 'blue' },
    leaf: { name: 'Calendar leaf on a photo', use: 'a deadline with a face or place to it', fields: ['month', 'day', 'time', 'headline', 'sub', 'button'], need: ['month', 'day', 'headline', 'photo'], max: 80, ground: 'ink' },
    month: { name: 'Month with the day marked', use: 'a vote or closing date this month or next', fields: ['headline', 'month', 'when', 'week', 'button'], need: ['headline', 'month', 'when', 'week'], max: 60, ground: 'paper' },
    days: { name: 'Days left', use: 'the last days before a vote or closing date', fields: ['number', 'headline', 'sub', 'button'], need: ['number', 'headline'], max: 80, ground: 'blue' },
    closing: { name: 'Time running out', use: 'the last day of a consultation or vote', fields: ['headline', 'sub', 'elapsed', 'first', 'second', 'button'], need: ['headline', 'elapsed', 'first', 'second'], max: 70, ground: 'tint' },
    notice: { name: 'Mock notice (satire)', use: 'satire only: a pretend form, board or penalty notice, always labelled', fields: ['from', 'items', 'headline', 'tag'], need: ['from', 'items', 'headline', 'tag'], max: 70, ground: 'blue' },
    doc: { name: 'Document', use: 'the exact words of a letter, Bill or ruling', fields: ['from', 'passage', 'headline', 'sub', 'button'], need: ['from', 'passage', 'headline'], max: 80, ground: 'tint' },
  };
  const LABELS = {
    layout: 'Design', ground: 'Background', cheer: 'Celebration', logo: 'Logo', label: 'Small line above', headline: 'Headline', sub: 'Supporting line', name: 'Name', role: 'Role and date',
    button: 'Button', number: 'Number', goal: 'Out of / goal', day: 'Day (e.g. 15)', month: 'Month (e.g. January)', time: 'Time', items: 'Lines (one per line: first part | second part)',
    first: 'First half', firstText: 'First half: detail', second: 'Second half', secondText: 'Second half: detail', outlet: 'Newspaper or outlet', dated: 'Date it was published',
    when: 'The date (2027-01-15)', week: 'Weekday letters, Monday first (M T W T F S S)', elapsed: 'Time gone, out of 100', signText: 'Waiting line (Add your name here)', tag: 'Label (Satire)',
    from: 'Whose document, and date', passage: 'Passage (exact words, *key words* marked)',
  };
  // Celebration for victories and good news, and how the logo shows.
  const CHEER = ['confetti', 'rays', 'bunting'], LOGOS = ['full', 'faint', 'none'];
  const BUTTONS = ['solid', 'pale', 'dark', 'line', 'arrow', 'bar', 'sign', 'link'];
  const str = (v) => (v == null ? '' : String(v)).trim();
  const plain = (t) => str(t).replace(/\*/g, '');
  // "a | b" lines, or [["a","b"]], or [{...}]: always pairs of strings.
  function itemsOf(v) {
    const rows = Array.isArray(v) ? v : str(v).split('\n').filter((x) => x.trim());
    return rows.map((r) => (Array.isArray(r) ? r : r && typeof r === 'object' ? [r.big ?? r.when ?? r.label ?? r.title, r.text ?? r.value ?? ''] : String(r).split('|')).map((x) => str(x))).filter((r) => r[0]);
  }
  // "27,264", "27.264", "27 264" and "1.2 million" as a number (NaN if it isn't one).
  function num(v) {
    const s = str(v).toLowerCase().replace(/(\d)[\s\u00a0\u202f.,'’](?=\d{3}(?!\d))/g, '$1');
    const m = s.match(/\d+(?:[.,]\d+)?/); if (!m) return NaN;
    return Number(m[0].replace(',', '.')) * (/\bmillion|\bmio|\bmln|\bmillones|\bm\b|\dm\b/.test(s) ? 1e6 : 1);
  }

  /* ---------------------------------------------------------------- check */
  const JUNK = /\b(undefined|NaN)\b|\[object |\{\{|\[(?:number|name|date|headline|photo|insert|tbc|x+)\b|lorem ipsum/i;
  const caps = (t) => { const l = plain(t).replace(/[^\p{L}]/gu, ''); return (l.length > 12 && l.replace(/[^\p{Lu}]/gu, '').length / l.length > 0.7) || (!/\p{Ll}/u.test(l) && (plain(t).match(/\p{Lu}{4,}/gu) || []).length > 1); };
  const TEXT_FIELDS = Object.keys(LABELS).filter((k) => !['layout', 'ground', 'items', 'cheer', 'logo'].includes(k));
  const has = (c, k) => (/^photo|^page$/.test(k) ? !!(c[k] && c[k].url) : k === 'items' ? itemsOf(c.items).length > 0 : !!str(c[k]));
  // Each issue: { code, field, msg }. An empty list means the card can go out.
  // A Bible reference on its own ("Acts 7:60", "Matthew 2:16-18 NIV", "1 Juan 4,8"), shown as the quote's citation.
  function scripture(v) {
    return /^(?:[1-3]\s?)?\p{Lu}[\p{Ll}.]+(?:\s(?:of\s|de\s)?\p{Lu}[\p{Ll}.]+)*\s\d+[:,.]\s?\d+(?:\s?[-–]\s?\d+(?:[:,.]\d+)?)?(?:,?\s*\(?(?:NIV|NIVUK|KJV|ESV|NRSV|RSV|NKJV|NLT)\)?)?$/u.test(String(v || '').trim());
  }

  function check(card) {
    const out = []; const add = (code, field, msg) => out.push({ code, field, msg });
    if (!card || typeof card !== 'object') return [{ code: 'empty', field: 'card', msg: 'There is no card.' }];
    if (card.template === 'carousel') {
      (card.slides || []).forEach((s, i) => { if (s && (s.template === 'cgo' || s.template === 'free')) check(s).forEach((x) => add(x.code, x.field, `Slide ${i + 1}: ${x.msg}`)); });
      return out;
    }
    const junk = (o, path) => {
      if (typeof o === 'string') { if (JUNK.test(o)) add('junk', path, `"${o.slice(0, 40)}" is a leftover, not words.`); return; }
      if (o && typeof o === 'object') Object.entries(o).forEach(([k, v]) => { if (!/url|credit|need|options/i.test(k)) junk(v, path ? `${path}.${k}` : k); });
    };
    junk(card, '');
    if (card.template === 'free') return out.concat(checkFree(card));
    if (card.template !== 'cgo') return out.concat(checkOld(card));
    const L = LAYOUTS[card.layout];
    if (!L) { add('layout', 'layout', `No layout "${str(card.layout)}". Use one of: ${Object.keys(LAYOUTS).join(', ')}.`); return out; }
    L.need.forEach((k) => { if (!has(card, k)) add(/^photo/.test(k) ? 'photo' : 'empty', k, `${L.name} needs ${LABELS[k] ? LABELS[k].toLowerCase() : k}.`); });
    if (card.ground && !GROUNDS[card.ground]) add('colour', 'ground', `Background must be one of: ${Object.keys(GROUNDS).join(', ')}.`);
    if (card.buttonStyle && !BUTTONS.includes(card.buttonStyle)) add('button', 'buttonStyle', `Button style must be one of: ${BUTTONS.join(', ')}.`);
    if (card.cheer && !CHEER.includes(card.cheer)) add('cheer', 'cheer', `Celebration must be one of: ${CHEER.join(', ')}.`);
    if (card.logo && !LOGOS.includes(card.logo)) add('logo', 'logo', `Logo must be one of: ${LOGOS.join(', ')}.`);
    if (card.layout === 'month' && has(card, 'when') && !/^\d{4}-\d{2}-\d{2}$/.test(str(card.when))) add('date', 'when', 'Give the date as 2027-01-15.');
    if (card.layout === 'month' && has(card, 'week') && str(card.week).split(/\s+/).length !== 7) add('date', 'week', 'Give seven weekday letters, Monday first.');
    if (card.layout === 'days' && plain(card.number).replace(/\D/g, '') !== plain(card.number)) add('number', 'number', 'Days left is a whole number.');
    if (card.layout === 'closing' && has(card, 'elapsed') && !(num(card.elapsed) >= 0 && num(card.elapsed) <= 100)) add('number', 'elapsed', 'Time gone is a number from 0 to 100.');
    const h = plain(card.headline);
    if (h.length > L.max) add('long', 'headline', `Headline is ${h.length} characters; ${L.name} takes ${L.max}.`);
    if (h && !/\s/.test(h) && !/[\u3000-\u9fff]/.test(h) && !['big', 'duo'].includes(card.layout)) add('short', 'headline', 'A one-word headline says nothing on its own.');
    ['headline', 'sub', 'first', 'second'].forEach((k) => { if (caps(card[k])) add('caps', k, `${LABELS[k]} is in capitals: write it as a sentence.`); });
    [['sub', 170], ['label', 60], ['button', 26], ['name', 44], ['role', 80], ['number', 14], ['passage', 260], ['first', 110], ['second', 110], ['firstText', 120], ['secondText', 120]].forEach(([k, n]) => {
      if (plain(card[k]).length > n) add('long', k, `${LABELS[k]} is ${plain(card[k]).length} characters; the most that stays readable is ${n}.`);
    });
    TEXT_FIELDS.forEach((k) => { if (/(^|\s)#\p{L}/u.test(str(card[k]))) add('hashtag', k, 'No hashtags on images.'); });
    const it = itemsOf(card.items);
    if (L.need.includes('items') && it.length) {
      const [lo, hi] = card.layout === 'bars' ? [2, 5] : [2, 6];
      if (it.length < lo || it.length > hi) add('items', 'items', `${L.name} takes ${lo} to ${hi} lines, not ${it.length}.`);
      if (card.layout === 'bars' && it.some((r) => !(num(r[1]) >= 0))) add('items', 'items', 'Each bar needs a number after the |.');
      if (it.some((r) => (r[0] + (r[1] || '')).length > 110)) add('long', 'items', 'Keep each line under 110 characters.');
    }
    if (card.layout === 'prog' || card.layout === 'dots') {
      const a = num(card.number), b = num(card.goal);
      if (has(card, 'number') && has(card, 'goal') && !(a >= 0 && b > 0 && a <= b)) add('number', 'number', 'The number must be no more than the goal.');
      if (card.layout === 'dots' && b > 400) add('number', 'goal', 'To-scale squares take up to 400. Give the ratio instead, such as 7 out of 10.');
    }
    return out;
  }
  // Fresh one-off designs keep their freedom, inside the brand's colours and a readable size.
  function onBrand(col) {
    const s = str(col).toLowerCase(); if (!s || s === 'none' || s === 'transparent' || s === 'true') return true;
    let r, g, b; const x = s.match(/^#([0-9a-f]{3,8})$/), f = s.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/);
    if (x) { const v = x[1].length < 6 ? x[1].split('').map((q) => q + q).join('') : x[1]; [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16)); } else if (f) [r, g, b] = f.slice(1, 4).map(Number); else return /^(white|black)$/.test(s);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d < 34) return true; // greys, near-whites and near-blacks
    let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4; hue = (hue * 60 + 360) % 360;
    return hue >= 200 && hue <= 232;
  }
  function checkFree(card) {
    const out = []; const add = (code, field, msg) => out.push({ code, field, msg }); const ls = Array.isArray(card.layers) ? card.layers : [];
    if (!ls.length) { add('empty', 'layers', 'The design has no layers.'); return out; }
    if (!onBrand(card.bg)) add('colour', 'bg', `${card.bg} is not one of our colours.`);
    ls.forEach((l, i) => {
      if (!l) return;
      if (l.type === 'text') {
        if (!str(l.text)) add('empty', `layers.${i}`, 'A text layer is empty.');
        else if (Number(l.size) < 2.6) add('tiny', `layers.${i}`, `"${str(l.text).slice(0, 30)}" is too small to read in a feed (size ${l.size}; 2.6 is the least).`);
      }
      if (l.type === 'photo' && !str(l.url)) add('photo', `layers.${i}`, 'A photo layer has no photo.');
      ['fill', 'color', 'hi', 'box', 'from', 'to', 'ring'].forEach((k) => { if (typeof l[k] === 'string' && !onBrand(l[k])) add('colour', `layers.${i}.${k}`, `${l[k]} is not one of our colours.`); });
    });
    // A one-off in the house look also keeps the house type, logo and margins.
    if (card.unique) {
      const t = ls.filter((l) => l && l.type === 'text' && str(l.text)), top = t.slice().sort((a, b) => Number(b.size) - Number(a.size))[0];
      if (!top) add('empty', 'layers', 'A unique design needs words.');
      else { if (caps(top.text) || t.some((l) => l.upper)) add('caps', 'layers', 'Its words are in capitals: write them as sentences.'); if (!/\s/.test(plain(top.text)) && !/\d/.test(top.text)) add('short', 'layers', 'A one-word headline says nothing on its own.'); }
      if (t.some((l) => !/^(robotoserif|roboto)$/.test(str(l.font || 'roboto').toLowerCase().replace(/[^a-z]/g, '')))) add('font', 'layers', 'Use Roboto Serif and Roboto only.');
      if (!ls.some((l) => l && l.type === 'logo')) add('logo', 'layers', 'It has no logo.');
      if (t.some((l) => Number(l.x || 0) < 4 || Number(l.x || 0) + Number(l.w ?? 100) > 97 || Number(l.y || 0) < 4 || Number(l.y || 0) + Number(l.h ?? 20) > 122)) add('edge', 'layers', 'Words run too close to the edge.');
    }
    return out;
  }
  const OLD_NEED = { ig1d: ['headline'], duo: [['headline', 'quote']], reel: ['caption'], bignum: ['number', 'label'], placard: ['headline'], vigil: ['headline'], phone: ['body'], beforeafter: ['beforeDate', 'beforeText', 'afterDate', 'afterText'], tick: ['question', 'options'], torn: ['headline'], newsbox: ['headline'], newscaps: ['headline'], newsecon: ['headline'], quote: ['quote', 'name'], stat: ['stat'] };
  function checkOld(card) {
    return (OLD_NEED[card.template] || []).filter((k) => ![].concat(k).some((x) => str(card[x])))
      .map((k) => { const f = [].concat(k)[0]; return { code: 'empty', field: f, msg: `The ${card.template} design has no ${f}.` }; });
  }

  /* -------------------------------------------------- old designs to new */
  // Words written in capitals go back to a sentence using the way the post
  // itself writes them ("WHO", "Westminster"), so names keep their capitals.
  const EN_CAPS = /^(january|february|april|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|christmas|easter|advent|god|jesus|christ|christian|christians)$/i;
  const MONTHS = /^(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre|gennaio|febbraio|aprile|maggio|giugno|luglio|settembre|ottobre|dicembre|janeiro|fevereiro|março|maio|junho|julho|setembro|outubro|novembro|dezembro|januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december|stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|września|października|listopada|grudnia|siječnja|veljače|ožujka|travnja|svibnja|lipnja|srpnja|kolovoza|rujna|listopada|studenoga|prosinca|januára|februára|apríla|mája|júna|júla|augusta|septembra|októbra|novembra|decembra|január|február|március|április|május|június|július|augusztus|szeptember|október|januar|februar|märz|august|dezember|de|del|du|di|do|le|la|el|les|los|las|et|y|e|und|en|i|a)$/i;
  // Ordinary words people put in capitals to stress them; never initials.
  const SHOUTED = /^(ever|never|not|no|all|now|only|every|stop|again|back|must|real|zero|both|more|none|why)$/i;
  // strict: a label in capitals is left off ('') when it has a word the post never shows us how to write.
  function sentence(text, sources, lang, { start = true, short = false, strict = false } = {}) {
    if (!caps(text) && !(short && /\p{Lu}{2}/u.test(str(text)) && !/\p{Ll}/u.test(str(text)))) return str(text);
    const seen = {}, titles = new Set();
    [].concat(sources || []).filter(Boolean).forEach((s) => {
      const words = String(s).split(/\s+/);
      words.forEach((w, i) => {
        const k = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''); if (!k) return;
        const start = i === 0 || /[.!?:"“”'‘«„(]$/.test(words[i - 1]) || /^["“'‘«„(]/.test(w);
        const note = (f, n) => { const e = (seen[f.toLowerCase()] = seen[f.toLowerCase()] || {}); e[f] = (e[f] || 0) + n; };
        note(k, start ? 0.2 : 1);
        // "cancel The Body": a title that starts with The keeps it.
        const next = str(words[i + 1]).match(/^\p{Lu}\p{Ll}[\p{L}'’-]*/u); if (k === 'The' && k === w && !start && next) titles.add(next[0]);
        // "dell'OMS" and "NHS's" also show how "OMS" and "NHS" are written.
        const parts = k.split(/['’]/); if (parts.length > 1) parts.forEach((f, j) => { if (f.length > 1) note(f, start && !j ? 0.2 : 1); });
      });
    });
    // Capitals in the sources only count when the word is not just part of a shouted line.
    const known = (b) => { const f = Object.entries(seen[b.toLowerCase()] || {}).filter(([x]) => x !== x.toUpperCase() || (x.length <= 5 && !SHOUTED.test(x))).sort((x, y) => y[1] - x[1]);
      // A little word only ever seen opening a sentence ("Se hace...") is not a name.
      return !f.length ? null : f[0][1] < 1 && f[0][0].length < 4 && f[0][0] !== f[0][0].toUpperCase() ? f[0][0].toLowerCase() : f[0][0]; };
    const bits = (b) => b.split(/(['’])/);
    if (strict && (str(text).match(/\p{L}[\p{L}'’-]*/gu) || []).some((w) => w.length > 1 && w === w.toUpperCase() && !known(w) && !MONTHS.test(w) && !(lang === 'en' && EN_CAPS.test(w)) && !bits(w).every((x) => x.length < 3 || known(x)))) return '';
    // German nouns take capitals, so a word the post never uses can't be guessed: leave the line as it is.
    if (lang === 'de' && (str(text).match(/\p{L}[\p{L}'’-]{2,}/gu) || []).some((w) => !known(w) && !bits(w).every((x) => x.length < 3 || known(x)))) return str(text);
    // A short line above only changes when every word in it is one we know how to write.
    if (!strict && !caps(text) && (str(text).match(/\p{L}[\p{L}'’-]*/gu) || []).some((w) => !known(w) && !(lang === 'en' && EN_CAPS.test(w)))) return str(text);
    const cap = (r) => r.charAt(0).toUpperCase() + r.slice(1);
    let first = start;
    return str(text).split(/(\s+)/).map((w) => {
      if (!w.trim()) return w;
      const out = w.replace(/[\p{L}\p{N}][\p{L}\p{N}'’\-.]*/gu, (k) => {
        const tail = (k.match(/[.'’-]+$/) || [''])[0], b = tail ? k.slice(0, -tail.length) : k;
        let r = known(b) || (/['’]/.test(b) ? bits(b).map((x) => (x.length > 1 && known(x)) || x.toLowerCase()).join('') : b.toLowerCase());
        if (lang === 'en' && EN_CAPS.test(b)) r = cap(b.toLowerCase());
        if (first) { r = cap(r); first = false; }
        return r + tail;
      });
      if (/(?:[.!?]["”’»*)]*|[·|])$/.test(w)) first = true;
      return out;
    }).join('').replace(/(?<=\s)the(?=\s+(\p{Lu}[\p{L}'’-]*))/gu, (m, n) => (titles.has(n) ? 'The' : m));
  }
  // A card in one of the older designs, as one of the approved ones. Returns
  // null when there is no fair equivalent (torn news sheets, phone, reel...).
  // The words of a "fresh" design that can't go out as drawn: its one biggest
  // line and the next one down. Null when no line stands out.
  function wordsOf(card, { sources = [], lang = '' } = {}) {
    const t = (card && Array.isArray(card.layers) ? card.layers : []).filter((l) => l && l.type === 'text' && str(l.text)).sort((a, b) => Number(b.size) - Number(a.size));
    const S = (x) => sentence(plain(x), sources, lang), ph = (card && card.layers || []).find((l) => l && l.type === 'photo' && str(l.url));
    if (!t.length || !/\s/.test(plain(t[0].text)) || (t[1] && Number(t[1].size) > Number(t[0].size) * 0.8)) return null;
    const next = t.slice(1).find((l) => Number(l.size) >= 3);
    const c = { template: 'cgo', layout: ph ? 'split' : 'type', ground: ph ? 'ink' : 'blue', headline: S(t[0].text) };
    if (next) c.sub = S(next.text); if (ph) c.photo = { url: ph.url, alt: ph.alt || '', fx: ph.fx, fy: ph.fy };
    return c;
  }
  // What the card shows, for people who can't see it.
  function altOf(card) {
    const j = (a) => a.map(plain).filter(Boolean).map((x) => (/[.!?…:”"»]$/.test(x) ? x : `${x}.`)).join(' ');
    if (card && card.template === 'carousel') return (card.slides || []).map(altOf).filter(Boolean).join(' ');
    const c = card || {}, two = [[c.first, c.firstText], [c.second, c.secondText]].map((r) => r.map(plain).filter(Boolean).join(': '));
    const days = c.layout === 'month' ? '' : c.day; const n = str(c.goal) && ['prog', 'dots'].includes(c.layout) ? `${str(c.number)} / ${str(c.goal)}` : [c.number, c.layout === 'big' ? c.headline : ''].map(plain).filter(Boolean).join(' ');
    return j([...['photo', 'photo2', 'photo3', 'page'].map((k) => (c[k] && c[k].alt) || ''), c.label, [days, c.month, c.time].map(plain).filter(Boolean).join(' '), n, c.layout === 'big' ? '' : c.headline,
      c.outlet && [c.outlet, c.dated].map(plain).filter(Boolean).join(', '), c.passage, c.from, ...two, ...itemsOf(c.items).map((r) => r.filter(Boolean).join(': ')), c.sub, [c.name, c.role].map(plain).filter(Boolean).join(', ')]);
  }
  function upgrade(card, { sources = [], button = '', lang = '' } = {}) {
    if (!card || typeof card !== 'object') return null;
    if (card.template === 'carousel') {
      const slides = (card.slides || []).map((s) => (s && s.template === 'cgo' ? s : upgrade(s, { sources, lang }) || s));
      return slides.some((s, i) => s !== card.slides[i]) ? { ...card, slides } : null;
    }
    const S = (t) => sentence(plain(t), sources, lang), P = card.photo && card.photo.url ? { photo: card.photo } : {}, T = card.template;
    const keep = card.photoOptions ? { photoOptions: card.photoOptions } : {};
    const need = card.photoNeed ? { photoNeed: card.photoNeed } : {};
    const go = (o) => { const c = { template: 'cgo', ...o, ...P, ...keep, ...need }; Object.keys(c).forEach((k) => { if (c[k] === '' || c[k] == null) delete c[k]; }); return c; };
    // The runs have named the same line many ways (headline, title, text...), so take whichever is there.
    const pick = (...ks) => { for (const k of ks) if (typeof card[k] === 'string' && str(card[k])) return card[k]; return ''; };
    const btn = button ? { button } : {}, L = (t) => sentence(plain(t), sources, lang, { short: true, strict: true }), small = L(pick('kicker', 'pill', 'label')), head = pick('headline', 'title', 'text', 'line'), rest = (...ks) => { const v = pick(...ks); return v === head ? '' : S(v); };
    const pic = !!(P.photo || need.photoNeed); // the finder's photo, when it finds one
    const grounds = () => ['blue', 'ink', 'tint'][plain(head).length % 3];
    const under = () => ['blue', 'paper', 'ink', 'tint'][plain(head || pick('question', 'overlay', 'body')).length % 4]; // the panel below a photograph
    const speech = /^[„“"«»].*[”“"»«]$/.test(plain(head)), q = pick('quote') || (T === 'duo' && speech ? head : '');
    if (T === 'ig1d' || T === 'placard') return head ? go({ layout: pic ? 'split' : 'type', ground: pic ? under() : grounds(), label: small, headline: S(head), sub: rest('sub', 'body', 'line', 'foot'), ...btn }) : null;
    if (T === 'duo' && q) {
      const name = str(card.name), who = !P.photo && !need.photoNeed && /^\p{Lu}\S+(\s+\S+){1,5}$/u.test(name) && !/\d/.test(name);
      return go({ layout: P.photo || who || need.photoNeed ? 'side' : 'type', ground: 'ink', italic: true, headline: quoted(q), name, role: str(card.role) || S(pick('kicker', 'tag', 'sub')), ...(who ? { photoNeed: { who: name } } : {}) });
    }
    if (T === 'duo') return head ? go({ layout: pic ? 'full' : 'type', label: pic ? '' : small, headline: S(head), sub: rest('tag', 'sub', 'line'), ...btn }) : null;
    if (T === 'bignum') {
      const under = pick('headline', 'label', 'title'), more = pick('sub', 'title', 'foot');
      return go({ layout: 'big', ground: 'blue', label: L(pick('kicker', 'pill')), number: str(card.number), headline: sentence(plain(under), sources, lang, { start: false }), sub: more === under ? '' : S(more), ...btn });
    }
    if (T === 'newscaps' && !P.photo && head) return go({ layout: 'type', ground: grounds(), headline: S(head), sub: rest('comment', 'sub', 'byline'), role: '', name: [pick('source', 'outlet'), pick('date')].filter(Boolean).join(', ') });
    if (T === 'tick' && pick('question', 'title', 'headline')) return go({ layout: pic ? 'split' : 'type', ground: pic ? under() : 'tint', headline: S(pick('question', 'title', 'headline')), sub: rest('foot', 'sub'), ...btn });
    if (T === 'phone' && pick('overlay', 'body', 'message')) { const h = pick('overlay', 'body', 'message'), more = pick('sub', 'message', 'body'); return go({ layout: pic ? 'split' : 'type', ground: pic ? under() : 'blue', headline: S(h), sub: more === h ? '' : S(more), ...btn }); }
    // Grief and prayer: a different quiet picture each time, found by the photo finder.
    if (T === 'vigil') return head ? go({ layout: 'full', ground: 'ink', italic: true, label: small, headline: /^".*"$/s.test(plain(head)) ? quoted(plain(head)) : S(head), ...(P.photo || need.photoNeed ? {} : { photoNeed: { q: 'candle dark church' } }), sub: rest('sub', 'body', 'foot') }) : null;
    if (T === 'beforeafter' || (T === 'free' && !card.layers && card.left && card.right)) {
      const side = (k, alt) => { const o = card[k] || card[alt]; return o && typeof o === 'object' ? [str(o.date || o.label), str(o.text)] : [pick(`${k}Date`, `${k}Label`), pick(`${k}Text`) || str(o)]; };
      const a = side('before', 'left'), b = side('after', 'right'), title = S(pick('headline', 'title', 'kicker', 'foot'));
      if (!a[1] || !b[1]) return null;
      if (title && title.length <= LAYOUTS.line.max) return { template: 'cgo', layout: 'line', ground: 'ink', headline: title, items: [a, b].map((r) => (r[0] ? `${r[0]} | ${S(r[1])}` : S(r[1]))).join('\n') };
      return { template: 'cgo', layout: 'duo', ground: 'blue', first: [a[0], S(a[1])].filter(Boolean).join(': '), second: [b[0], S(b[1])].filter(Boolean).join(': ') };
    }
    // A "fresh" design that came without its drawing: its words, or its list.
    if (T === 'free' && !card.layers && head) {
      const list = Array.isArray(card.items) && card.items.length > 1;
      return go({ layout: list ? 'list' : P.photo ? 'split' : 'type', ground: list ? 'paper' : P.photo ? 'ink' : grounds(), label: list ? '' : small, headline: S(head), items: list ? card.items.map((i) => (typeof i === 'string' ? S(i) : i)) : null, sub: rest('sub', 'foot') });
    }
    return null;
  }
  const quoted = (q) => { const t = str(q).replace(/^"(.*)"$/s, '“$1”'); return /^[“„«]/.test(t) ? t : `“${t}”`; };

  /* ----------------------------------------------------------------- draw */
  function draw(ctx, W, H, c, env) {
    const k = W / 540, w = 540, h = H / k, L = LAYOUTS[c.layout] ? c.layout : 'type', D = LAYOUTS[L];
    ctx.save(); ctx.scale(k, k); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    const g = GROUNDS[c.ground] || GROUNDS[D.ground || 'ink'];
    const tall = h > 800, M = 36, T0 = tall ? 120 : 40, B0 = tall ? 150 : 34; // Stories keep clear of the app's own buttons
    const rect = (x, y, ww, hh, col) => { ctx.fillStyle = col; ctx.fillRect(x, y, ww, hh); };
    const shade = (x, y, ww, hh, stops) => { const q = ctx.createLinearGradient(0, y, 0, y + hh); stops.forEach(([p, a]) => q.addColorStop(p, `rgba(12,15,19,${a})`)); ctx.fillStyle = q; ctx.fillRect(x, y, ww, hh); };
    let shot = null; // the box of the first credited photograph, for its credit
    const pic = (p, x, y, ww, hh) => {
      if (!shot && p && p.url && p.credit) shot = [Math.max(0, x), Math.max(0, y), Math.min(w, x + ww), Math.min(h, y + hh)];
      ctx.save(); ctx.beginPath(); ctx.rect(x, y, ww, hh); ctx.clip();
      // pan: [slide, slides] runs one wide picture across a carousel.
      if (p && Array.isArray(p.pan) && p.pan[1] > 1) env.photo(ctx, p, x - p.pan[0] * ww, y, ww * p.pan[1], hh); else env.photo(ctx, p || {}, x, y, ww, hh);
      ctx.restore();
    };
    const font = (size, fam, weight, it) => { ctx.font = `${it ? 'italic ' : ''}${weight} ${size}px ${fam}`; };
    const track = (em, size) => { if ('letterSpacing' in ctx) ctx.letterSpacing = `${(em * size).toFixed(2)}px`; };
    // Words with their *marks*, wrapped to a width.
    // Typewriter quote marks become proper ones.
    const curl = (t) => t.replace(/(^|[\s([{*—–-])'(?=\S)/g, '$1‘').replace(/'/g, '’').replace(/(^|[\s([{*—–-])"(?=\S)/g, '$1“').replace(/"/g, '”');
    const parse = (t) => { const out = []; let hi = false; curl(str(t)).split('\n').forEach((para, pi) => { para.split(/\s+/).filter(Boolean).forEach((word, wi) => { const parts = []; word.split(/(\*)/).forEach((p) => { if (p === '*') hi = !hi; else if (p) parts.push([p, hi]); }); if (parts.length) out.push({ parts, t: parts.map((p) => p[0]).join(''), br: pi > 0 && wi === 0 }); }); }); return out; };
    const lines = (ws, ww) => { const out = []; let cur = [], cw = 0; const sp = ctx.measureText(' ').width; ws.forEach((x) => { const m = ctx.measureText(x.t).width; if (cur.length && (x.br || cw + sp + m > ww)) { out.push(cur); cur = []; cw = 0; } cw += (cur.length ? sp : 0) + m; cur.push(x); }); if (cur.length) out.push(cur); return out; };
    const wide = (ln) => ctx.measureText(ln.map((x) => x.t).join(' ')).width;
    // One text block: measured once, drawn later. Headlines are balanced so no line is left with one word.
    const block = (t, o) => {
      const { size, fam = SANS, weight = 430, it = false, lh = 1.4, ls = 0, ww, balance = false } = o; font(size, fam, weight, it); track(ls, size);
      const ws = parse(t); let ln = lines(ws, ww), use = ww; const over = ws.some((x) => ctx.measureText(x.t).width > ww);
      if (balance && ln.length > 1 && ln.length < 10) { let lo = ww * 0.55, hi = ww; for (let i = 0; i < 9; i++) { const mid = (lo + hi) / 2; if (lines(ws, mid).length > ln.length || ws.some((x) => ctx.measureText(x.t).width > mid)) lo = mid; else hi = mid; } use = hi; ln = lines(ws, use); }
      track(0, size);
      return { h: ln.length * size * lh, over, n: ln.length, draw: (x, y, col) => {
        font(size, fam, weight, it); track(ls, size); const sp = ctx.measureText(' ').width; let yy = y + size * lh * 0.5 + size * 0.34;
        ln.forEach((line) => { let xx = x; if (o.align === 'center') xx = x + (ww - wide(line)) / 2;
          line.forEach((word, i) => { if (i) xx += sp; word.parts.forEach(([p, hi]) => { const m = ctx.measureText(p).width; if (hi && o.mark) { ctx.fillStyle = o.mark; ctx.fillRect(xx - 2, yy - size * 0.88, m + (word.parts.length > 1 ? 2 : sp), size * 1.2); } ctx.fillStyle = col; ctx.fillText(p, xx, yy); xx += m; }); }); yy += size * lh; });
        track(0, size); } };
    };
    const head = (t, size, ww, it, fam) => (fam === NEWS ? block(t, { size, fam, weight: 650, lh: 1.04, ls: -0.022, ww, balance: true }) : it ? block(t, { size, fam: SERIF, weight: 440, it: true, lh: 1.17, ls: -0.025, ww, balance: true }) : block(t, { size, fam: SERIF, weight: 560, lh: 1.1, ls: -0.032, ww, balance: true }));
    const small = (t, size, ww, weight = 430) => block(t, { size, ww, weight });

    /* the logo (full colour or solid white), the credit a licence asks for, and square buttons */
    const logo = (x, y, neg, lw = 92) => { const im = neg ? env.logo.neg : env.logo.pos; if (!im || !im.naturalWidth || c.logo === 'none') return; ctx.save(); ctx.globalAlpha = c.logo === 'faint' ? 0.5 : 1; ctx.drawImage(im, x, y, lw, lw * im.naturalHeight / im.naturalWidth); ctx.restore(); };
    const LH = 92 * 198 / 600;
    const arrow = (x, y, col) => { ctx.strokeStyle = col; ctx.lineWidth = 2.6; ctx.lineCap = 'butt'; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 16, y); ctx.moveTo(x + 9.5, y - 6.5); ctx.lineTo(x + 16, y); ctx.lineTo(x + 9.5, y + 6.5); ctx.stroke(); };
    const style = str(c.button) ? (BUTTONS.includes(c.buttonStyle) ? c.buttonStyle : '') : '';
    const barH = style === 'bar' ? 76 : 0;
    const button = (x, bottom, gg, room) => { // returns its height; draws upwards from `bottom`
      const t = str(c.button); if (!t || style === 'bar') return 0;
      if (style === 'sign') { font(26, SERIF, 500, true); const ph = str(c.signText) || 'Add your name here'; ctx.fillStyle = gg.fg; ctx.save(); ctx.globalAlpha = 0.7; ctx.fillText(ph, x + 32, bottom - 38, room - 32); ctx.restore(); font(24, SANS, 600); ctx.fillText('✕', x + 2, bottom - 38); rect(x, bottom - 30, room, 2.5, gg.fg); font(17, SANS, 500); ctx.fillText(t, x, bottom - 6, room); return 66; }
      font(22, SANS, 650); const m = ctx.measureText(t).width;
      if (style === 'link') { ctx.fillStyle = gg.fg; ctx.fillText(t, x, bottom - 14, room); rect(x, bottom - 6, Math.min(m, room), 3, gg.bg === BLUE ? '#fff' : BLUE); return 34; }
      const kind = style && style !== 'arrow' ? style : style === 'arrow' ? (gg.bg === BLUE ? 'pale' : 'solid') : gg.btn;
      const [bg, fg] = { solid: [BLUE, '#fff'], pale: ['#EEF3F9', INK], dark: [INK, LIGHT], line: ['', gg.fg] }[kind];
      const hh = 58, ar = style === 'arrow' ? 52 : 0, bw = Math.min(room, m + 44 + ar), yy = bottom - hh;
      if (bg) rect(x, yy, bw, hh, bg); else { ctx.strokeStyle = fg; ctx.lineWidth = 2; ctx.strokeRect(x + 1, yy + 1, bw - 2, hh - 2); }
      if (ar) { rect(x + bw - ar, yy, ar, hh, 'rgba(21,24,29,.16)'); arrow(x + bw - ar + 17, yy + hh / 2, fg); }
      ctx.fillStyle = fg; ctx.fillText(t, x + 22, yy + hh / 2 + 7.6, bw - 44 - ar); return hh;
    };
    const footH = str(c.button) && style !== 'bar' ? (style === 'sign' ? 66 : style === 'link' ? 34 : 58) : LH;
    const foot = (gg, x = M, ww = w - 2 * M, bottom = h - B0 - barH) => { logo(x + ww - 92, bottom - LH, gg.neg); button(x, bottom, gg, ww - 92 - 26); if (str(c.tag) && !str(c.button)) { font(19, SANS, 550); ctx.fillStyle = gg.fg; ctx.fillText(str(c.tag), x, bottom - 6); } };
    const bar = () => { if (!barH) return; const y = h - barH - (tall ? B0 - 34 : 0); rect(0, y, w, barH, BLUE); font(25, SANS, 650); ctx.fillStyle = '#fff'; ctx.fillText(str(c.button), M, y + 47, w - 2 * M - 40); arrow(w - M - 18, y + 38, '#fff'); };

    /* celebration: the same card always gets the same confetti */
    const cheer = CHEER.includes(c.cheer) ? c.cheer : '';
    const bits = (x, y, ww, hh, n, cols, big = 24) => { let r = 7; for (const q of str(c.headline)) r = (r * 31 + q.codePointAt(0)) % 2147483647; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647; rnd();
      ctx.save(); ctx.beginPath(); ctx.rect(x, y, ww, hh); ctx.clip(); const nc = Math.ceil(Math.sqrt(n * ww / hh)), nr = Math.ceil(n / nc);
      for (let i = 0; i < nc * nr; i++) { const a = big * (0.5 + rnd() * 0.5), b = a * (0.4 + rnd() * 0.5); ctx.save(); ctx.translate(x + ((i % nc) + 0.15 + rnd() * 0.7) * ww / nc, y + (Math.floor(i / nc) + 0.15 + rnd() * 0.7) * hh / nr); ctx.rotate(rnd() * 3); rect(-a / 2, -b / 2, a, b, cols[i % cols.length]); ctx.restore(); } ctx.restore(); };
    const flags = (y, cols) => { ctx.strokeStyle = INK; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(-10, y); ctx.quadraticCurveTo(w / 2, y + 70, w + 10, y); ctx.stroke(); for (let i = 0; i < 9; i++) { const t = (i + 0.5) / 9, fx = t * (w + 20) - 10, fy = y + 140 * t * (1 - t); ctx.fillStyle = cols[i % 3]; ctx.beginPath(); ctx.moveTo(fx - 25, fy - 1); ctx.lineTo(fx + 25, fy - 1); ctx.lineTo(fx, fy + 58); ctx.fill(); } };
    const burst = (cy, gg) => { ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip(); ctx.fillStyle = gg.bg === BLUE ? '#5C97F7' : gg.bg === INK ? '#1E2630' : '#DCE7F8'; for (let i = 0; i < 18; i++) { const a = i * Math.PI / 9; ctx.beginPath(); ctx.moveTo(w / 2, cy); ctx.lineTo(w / 2 + 1500 * Math.cos(a), cy + 1500 * Math.sin(a)); ctx.lineTo(w / 2 + 1500 * Math.cos(a + Math.PI / 18), cy + 1500 * Math.sin(a + Math.PI / 18)); ctx.fill(); } ctx.restore(); };
    const paperBits = (gg) => (gg.bg === BLUE ? [LIGHT, TINT, INK, '#A9C8FF'] : gg.bg === INK ? [BLUE, LIGHT, TINT] : [BLUE, INK, '#A9C8FF']);
    // On plain ground it takes the top of the card; returns where the words may start.
    const party = (gg) => { if (!cheer) return T0; const top = tall ? 90 : 0; if (cheer === 'bunting') { flags(top - 2, gg.bg === BLUE ? [LIGHT, INK, TINT] : [BLUE, gg.bg === INK ? LIGHT : INK, '#A9C8FF']); return top + 116; } if (cheer === 'rays') burst(top + 130, gg); bits(-10, top - 10, w + 20, 215, 54, paperBits(gg)); return top + 222; };
    // Over a photo it stays at the edges, off people's faces.
    const garland = (seam) => { if (!cheer) return; if (cheer === 'bunting') flags(-2, [BLUE, LIGHT, INK]); else { bits(-10, -10, w + 20, 76, 22, [BLUE, LIGHT, TINT]); if (seam) bits(-10, seam - 34, w + 20, 40, 14, [BLUE, LIGHT, TINT], 20); } };

    // A column of words that always fits: the headline grows to fill the room
    // and shrinks before anything is cut. Returns where the words start.
    let fits = true;
    const stack = (x, y, ww, hh, gg, o = {}) => {
      const gap = 14, cite = !!c.italic && scripture(c.sub), hs = (o.heads || [['headline', c.italic, 0]]);
      const make = (size, s2) => { const out = [];
        if (!o.noLabel && str(c.label)) out.push([small(plain(c.label), 19 * s2, ww, 500), gg.mu]);
        if (o.number) { let ns = o.number; font(ns, SERIF, 600); track(-0.065, ns); while (ns > 40 && ctx.measureText(plain(c.number)).width > ww) { ns -= 2; font(ns, SERIF, 600); track(-0.065, ns); } track(0, ns); out.push([block(plain(c.number).replace(/ /g, '\u00a0'), { size: ns, fam: SERIF, weight: 600, lh: 1.02, ls: -0.065, ww: ww + 40 }), gg.num, -4]); }
        hs.forEach(([f, it]) => { if (str(c[f])) out.push([head(plain(c[f]), size, ww, it, o.fam), gg.fg, 0, 1]); });
        if (o.mid) out.push([o.mid(ww, s2), gg.fg]);
        if (!o.noSub && str(c.sub)) out.push(cite ? [small(plain(c.sub), 19 * s2, ww, 600), gg.bg === BLUE ? '#fff' : gg.neg ? '#7FB0FF' : '#2B6BDB', 0, 0, 1] : [small(plain(c.sub), (o.subSize || 21) * s2, ww), gg.mu]);
        if (!o.noSub && str(c.name)) out.push([{ ...by(ww, s2) }, gg.mu]);
        return out; };
      const by = (bw, s2) => { const a = block(plain(c.name), { size: 19 * s2, ww: bw, weight: 700, lh: 1.35 }), b = str(c.role) ? block(plain(c.role), { size: 19 * s2, ww: bw, lh: 1.35 }) : null; return { h: a.h + (b ? b.h : 0), draw: (bx, yy, col) => { a.draw(bx, yy, col); if (b) b.draw(bx, yy + a.h, col); } }; };
      const gapOf = (b) => (b[4] ? 8 : gap), total = (bs) => bs.reduce((a, b, i) => a + b[0].h + (i ? gapOf(b) : 0), 0);
      // A headline written with its own line breaks keeps them: the size drops until each line fits whole (Chris, 22 Dec 2026).
      const breaks = hs.some(([f]) => /\n/.test(str(c[f]))) ? Math.max(...hs.map(([f]) => str(c[f]).split('\n').filter((l) => l.trim()).length)) : 0;
      const maxLines = breaks || o.maxLines || 7; let best = null;
      for (const s2 of o.sizes || [1, 0.92, 0.84]) { for (let s = o.max || 54; s >= (s2 > 1 ? 40 : o.min || 24); s--) { const bs = make(s, s2); if (total(bs) <= hh * (o.fill || 1) && !bs.some((b) => b[0].over || (b[3] && b[0].n > maxLines))) { best = bs; break; } } if (best) break; }
      if (!best) { best = make(o.min || 24, 0.84); if (total(best) > hh + 1 || best.some((b) => b[0].over)) fits = false; }
      let yy = o.at === 'bottom' ? y + hh - total(best) : o.at === 'middle' ? y + Math.max(0, (hh - total(best)) / 2) : y; const start = yy;
      const paint = () => best.forEach((r, i) => { const [b, col, dx] = r; if (i) yy += gapOf(r); b.draw(x + (dx || 0), yy, col); yy += b.h; });
      if (o.before) o.before(start); paint(); return start;
    };
    const base = h - B0 - barH, colH = (top) => base - footH - 20 - top;
    const P = c.photo, fg = PHOTO;

    if (L === 'full') {
      pic(P, 0, 0, w, h); const up = c.at === 'top';
      if (up) { shade(0, 0, w, h * 0.62, [[0, 0.88], [0.25, 0.8], [1, 0]]); shade(0, h - 190, w, 190, [[0, 0], [1, 0.75]]); stack(M, T0, w - 2 * M, h * 0.42, fg, { max: 54 }); } else stack(M, h * 0.42, w - 2 * M, base - footH - 20 - h * 0.42, fg, { max: 54, at: 'bottom', before: (y) => { const t = Math.max(0, y - 150); shade(0, t, w, h - t, [[0, 0], [150 / (h - t), 0.72], [1, 0.95]]); } });
      garland(); foot(fg);
    } else if (L === 'split') {
      // The words sit just above the button and the photo grows down to meet them, so a short headline leaves no empty band (Chris, 22 Dec 2026).
      const ph0 = Math.round(h * 0.53), top = ph0 + 26; rect(0, 0, w, h, g.bg);
      stack(M, top, w - 2 * M, colH(top), g, { max: cheer ? 66 : 48, at: 'bottom', before: (start) => { const ph = Math.max(ph0, Math.min(Math.round(h * 0.68), start - 26)); pic(P, 0, 0, w, ph); garland(ph); } }); foot(g);
    } else if (L === 'top') {
      const ph = Math.round(h * 0.5); rect(0, 0, w, h, g.bg); pic(P, 0, h - ph, w, ph); stack(M, T0, w - 2 * M, h - ph - T0 - 24, g, { max: 54 }); shade(0, h - 150 - barH, w, 150 + barH, [[0, 0], [1, 0.68]]); foot(fg);
    } else if (L === 'side') {
      const pw = 224, tx = c.flip ? pw + 30 : M; rect(0, 0, w, h, g.bg); pic(P, c.flip ? 0 : w - pw, 0, pw, h); const tw = w - pw - 64;
      const bh = str(c.button) ? 58 + 18 : 0; stack(tx, T0, tw, base - LH - bh - 22 - T0, g, { max: 42, subSize: 20, maxLines: 10 }); button(tx, base - LH - 18, g, tw); logo(tx, base - LH, g.neg);
    } else if (L === 'inset') {
      const ph = Math.round(h * 0.45), z = c.bleed; rect(0, 0, w, h, g.bg); if (z) pic(P, 96, 0, w - 96, ph + 36); else pic(P, M, M + (tall ? 70 : 0), w - 2 * M, ph); const y = ph + 60 + (tall && !z ? 70 : 0); stack(M, y, w - 2 * M, colH(y), g, { max: 48, noLabel: true }); foot(g);
    } else if (L === 'band') {
      pic(P, 0, 0, w, h); shade(0, h - 170, w, 170, [[0, 0], [1, 0.72]]); const bw = w - 54, max = 230, bb = base - footH - 26;
      stack(M, bb - max, bw - M - 34, max - 28, g, { max: 42, at: 'bottom', noLabel: true, before: (y) => rect(0, y - 26, bw, bb - y + 26, g.bg) }); foot(fg);
    } else if (L === 'frame') {
      const fh = 150; rect(0, 0, w, h, g.bg); pic(P, 18, 18, w - 36, h - 36 - fh); const by = str(c.button); font(22, SANS, 650); const bw = by ? Math.min(230, ctx.measureText(by).width + 44) : 92;
      const hh = fh - 26, y = h - fh - 6; stack(32, y, w - 64 - bw - 20, hh, g, { max: 34, min: 20, at: 'middle', noLabel: true, noSub: true }); if (by) { button(w - 30 - bw, y + hh / 2 + 29, g, bw); logo(w - 18 - 92 - 12, 30, true); } else logo(w - 30 - 92, y + hh / 2 - LH / 2, g.neg);
    } else if (L === 'trio') {
      const ph = Math.round(h * 0.45), a = 334, r = a + 6; rect(0, 0, w, h, g.bg); pic(P, 0, 0, a, ph); pic(c.photo2, r, 0, w - r, ph / 2 - 3); pic(c.photo3, r, ph / 2 + 3, w - r, ph / 2 - 3); stack(M, ph + 28, w - 2 * M, colH(ph + 28), g, { max: 50, noLabel: true }); foot(g);
    } else if (L === 'big') {
      const over = !!(P && P.url), gg = over ? { ...fg } : g; if (over) { pic(P, 0, 0, w, h); rect(0, 0, w, h, 'rgba(12,15,19,.66)'); } else rect(0, 0, w, h, g.bg); const ty = party(gg); stack(M, ty, w - 2 * M, colH(ty), gg, { number: 170, max: 56 }); foot(gg);
    } else if (L === 'prog') {
      const ph = Math.round(h * 0.45), r = Math.max(0.02, Math.min(1, num(c.number) / num(c.goal) || 0)); rect(0, 0, w, h, g.bg); pic(P, 0, 0, w, ph); rect(0, ph, w, 12, '#8FA0B6'); rect(0, ph, w * r, 12, g.bg === BLUE ? '#fff' : BLUE);
      font(22, SANS, 700); ctx.fillStyle = g.fg; ctx.fillText(plain(c.number), M, ph + 46); font(20, SANS, 500); ctx.fillStyle = g.mu; const t = plain(c.goal); ctx.fillText(t, w - M - ctx.measureText(t).width, ph + 46); stack(M, ph + 64, w - 2 * M, colH(ph + 64), g, { max: 46, noLabel: true }); foot(g);
    } else if (L === 'date') {
      const bw = 196, bh = Math.round(h * 0.39), over = P && P.url; rect(0, 0, w, h, g.bg); if (over) pic(P, bw, 0, w - bw, bh); const dw = over ? bw : w; rect(0, 0, dw, bh, g.bg === BLUE ? INK : BLUE);
      const mid = (t, size, fam, weight, y, ls = 0) => { font(size, fam, weight); track(ls, size); ctx.fillStyle = LIGHT; const m = ctx.measureText(t).width; const s = Math.min(1, (dw - 24) / m); ctx.save(); ctx.translate(dw / 2, y); ctx.scale(s, s); ctx.fillText(t, -m / 2, 0); ctx.restore(); track(0, size); };
      const cy = bh / 2 + (str(c.time) ? -14 : 0); mid(plain(c.day), 118, SERIF, 600, cy + 24, -0.05); mid(plain(c.month), 27, SANS, 550, cy + 66); if (str(c.time)) mid(plain(c.time), 22, SANS, 500, cy + 98); stack(M, bh + 30, w - 2 * M, colH(bh + 30), g, { max: 52, noLabel: true }); foot(g);
    } else if (L === 'list' || L === 'line') {
      const it = itemsOf(c.items), gg = P && P.url ? fg : g; rect(0, 0, w, h, g.bg); if (P && P.url) { pic(P, 0, 0, w, h); rect(0, 0, w, h, 'rgba(12,15,19,.78)'); }
      const ty = party(gg), short = L === 'list' && it.every((r) => r[1] && r[0].length <= 9);
      const mid = (ww, s2) => { const rows = it.map(([a, b], i) => {
        if (L === 'line') { const A = small(plain(a), 20 * s2, ww - 34, 650), B = b ? small(plain(b), 20 * s2, ww - 34) : null, hh = A.h + (B ? B.h : 0); return { h: hh + (i < it.length - 1 ? 22 * s2 : 0), draw: (x, y) => { const last = i === it.length - 1, s = last ? 22 : 14; if (!last) rect(x + 8, y + 12, 3, hh + 22 * s2, 'rgba(143,160,182,.7)'); rect(x + 9.5 - s / 2, y + 13 - s / 2, s, s, last ? (gg.bg === BLUE ? '#fff' : BLUE) : gg.fg); A.draw(x + 34, y, gg.fg); if (B) B.draw(x + 34, y + A.h, gg.fg); } }; }
        const nw = short ? 118 : ww, A = block(plain(a), { size: (short ? 30 : 25) * s2, fam: SERIF, weight: 600, lh: 1.15, ls: -0.03, ww: nw }), B = b ? small(plain(b), 21 * s2, short ? ww - nw - 14 : ww) : null, p = 12 * s2, hh = short ? Math.max(A.h, B.h) : A.h + (B ? B.h + 2 : 0);
        return { h: hh + 2 * p, draw: (x, y) => { ctx.save(); ctx.globalAlpha = 0.22; rect(x, y, ww, 1.5, gg.fg); ctx.restore(); A.draw(x, y + p, b ? gg.num : gg.fg); if (B) B.draw(short ? x + nw + 14 : x, y + p + (short ? 2 : A.h + 2), gg.fg); } }; });
      return { h: rows.reduce((a, r) => a + r.h, 0), draw: (x, y) => { let yy = y; rows.forEach((r) => { r.draw(x, yy); yy += r.h; }); } }; };
      stack(M, ty, w - 2 * M, colH(ty), gg, { max: 54, min: 26, mid, noLabel: true, sizes: [1.3, 1.15, 1, 0.92, 0.84], fill: 0.97 }); foot(gg);
    } else if (L === 'bars') {
      const it = itemsOf(c.items), v = it.map((r) => num(r[1]) || 0), top = Math.max(...v, 1e-9), hot = v.indexOf(top); rect(0, 0, w, h, g.bg);
      const mid = (ww, s2) => { const bh = 290 * s2, n = it.length || 1, gp = 24, bw = (ww - gp * (n - 1)) / n, labs = it.map((r) => small(plain(r[0]), 18, bw)), lh = Math.max(0, ...labs.map((l) => l.h)); return { h: bh + lh + 10, draw: (x, y) => it.forEach((r, i) => { const xx = x + i * (bw + gp), hh = Math.max(3, v[i] / top * (bh - 58)); rect(xx, y + bh - hh, bw, hh, i === hot ? (g.bg === BLUE ? '#fff' : BLUE) : 'rgba(110,122,138,.55)'); let s = 42; font(s, SERIF, 600); const t = plain(r[1]); while (s > 16 && ctx.measureText(t).width > bw + 10) font(--s, SERIF, 600); ctx.fillStyle = g.fg; ctx.fillText(t, xx, y + bh - hh - 12); labs[i].draw(xx, y + bh + 8, g.mu); }) }; };
      stack(M, T0, w - 2 * M, colH(T0), g, { max: 48, mid, noLabel: true, subSize: 19 }); foot(g);
    } else if (L === 'dots') {
      const N = Math.min(400, Math.round(num(c.goal)) || 1), on = Math.round(num(c.number)) || 0; rect(0, 0, w, h, g.bg);
      const mid = (ww, s2) => { const room = (h < 800 ? 270 : 420) * s2; let cols = N <= 20 ? Math.min(N, N % 5 ? 4 : 5) : 1; while (cols < N && (ww / cols > 100 || Math.ceil(N / cols) * (ww / cols) > room)) cols++; const cell = ww / cols, gp = Math.max(1.5, cell * 0.14); return { h: Math.ceil(N / cols) * cell, draw: (x, y) => { for (let i = 0; i < N; i++) { ctx.save(); if (i >= on) ctx.globalAlpha = 0.17; rect(x + (i % cols) * cell, y + Math.floor(i / cols) * cell, cell - gp, cell - gp, i < on ? (g.bg === BLUE ? LIGHT : BLUE) : g.fg); ctx.restore(); } } }; };
      stack(M, T0, w - 2 * M, colH(T0), g, { max: 50, mid, noLabel: true }); foot(g);
    } else if (L === 'duo') {
      const fh = str(c.headline) ? 140 : 0, hh = (h - fh) / 2;
      [['photo', 'first', 0], ['photo2', 'second', hh]].forEach(([p, f, y], i) => { const o = c[p]; if (o && o.url) { pic(o, 0, y, w, hh); shade(0, y, w, hh, [[0.2, 0], [1, 0.88]]); } else rect(0, y, w, hh, i ? BLUE : INK); stack(M, y + 24, w - 2 * M, hh - 48 - (!fh && i ? LH + 14 : 0), PHOTO, { heads: [[f, c.italic]], max: 38, min: 20, at: 'bottom', noLabel: true, noSub: true }); });
      rect(0, hh - 2, w, 4, PAPER); if (fh) { const gg = g.bg === BLUE ? GROUNDS.ink : g; rect(0, 2 * hh, w, fh, gg.bg); stack(M, 2 * hh + 14, w - 2 * M - 116, fh - 28, gg, { max: 32, min: 20, at: 'middle', noLabel: true, noSub: true }); logo(w - M - 92, 2 * hh + fh / 2 - LH / 2, gg.neg); } else logo(w - M - 92, h - B0 - LH, true);
    } else if (L === 'cols') {
      const fh = 124, pics = c.photo && c.photo.url && c.photo2 && c.photo2.url, ph = pics ? Math.round(h * 0.36) : tall ? 90 : 14; rect(0, 0, w, h, g.bg); rect(w / 2, 0, w / 2, h - fh, g.bg === PAPER ? TINT : PAPER);
      [['photo', 'first', 'firstText', 0, g], ['photo2', 'second', 'secondText', w / 2, g.bg === PAPER ? GROUNDS.tint : GROUNDS.paper]].forEach(([p, a, b, x, gg]) => { if (pics) pic(c[p], x, 0, w / 2, ph); const t = small(plain(c[b]), 19, w / 2 - 52); stack(x + 28, ph + 24, w / 2 - 52, h - fh - ph - 48 - (str(c[b]) ? t.h + 10 : 0), gg, { heads: [[a]], max: 34, min: 20, noLabel: true, noSub: true, mid: str(c[b]) ? () => ({ h: 0, draw: (xx, y) => t.draw(xx, y, gg.mu) }) : null }); });
      rect(0, h - fh, w, fh, INK); stack(28, h - fh + 14, w - 56 - 112, fh - 28, GROUNDS.ink, { max: 30, min: 19, at: 'middle', noLabel: true, noSub: true }); logo(w - 28 - 92, h - fh / 2 - LH / 2, true);
    } else if (L === 'article') {
      const y0 = tall ? 120 : 38; rect(0, 0, w, h, g.bg); const cl = g.fg; font(25, SERIF, 650); ctx.fillStyle = cl; ctx.fillText(plain(c.outlet), M, y0 + 20, 290); font(17, SANS, 450); const d = plain(c.dated); ctx.fillText(d, w - M - ctx.measureText(d).width, y0 + 18); rect(M, y0 + 36, w - 2 * M, 2, cl);
      const y = y0 + 54, ph = P && P.url ? 190 : 0; stack(M, y, w - 2 * M, colH(y) - ph - (ph ? 16 : 0), g, { fam: NEWS, max: 72, noLabel: true }); if (ph) pic(P, M, base - footH - 20 - ph, w - 2 * M, ph); foot(g);
    } else if (L === 'page') {
      const fh = str(c.button) ? 230 : 184, pg = c.page || {}; if (P && P.url) { pic(P, 0, 0, w, h); rect(0, 0, w, h, 'rgba(12,15,19,.5)'); } else rect(0, 0, w, h, INK);
      ctx.save(); ctx.translate(w / 2, 40); ctx.rotate((c.tilt ?? -2) * Math.PI / 180); ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 50; ctx.shadowOffsetY = 20; rect(-205, 0, 410, 640, '#EDEFF2'); ctx.shadowColor = 'transparent'; pic({ fy: 0, ...pg }, -205, 0, 410, 640); ctx.restore();
      const y = h - fh - (tall ? 90 : 0); rect(0, y, w, h - y, BLUE); const gg = GROUNDS.blue; font(16, SANS, 500); ctx.fillStyle = gg.fg; const cr = [c.outlet, c.dated].map(plain).filter(Boolean).join(', '); ctx.fillText(cr, M, y + 30, w - 2 * M); stack(M, y + 42, w - 2 * M, base - footH - 12 - y - 42, gg, { max: 34, min: 19, noLabel: true, subSize: 18 }); foot(gg);
    } else if (L === 'sheet') {
      rect(0, 0, w, h, g.bg); const end = stack(M, T0, w - 2 * M, 130, g, { max: 38, min: 22, noLabel: true, noSub: true }), it = itemsOf(c.items).slice(0, 5), y = end + 148, room = base - footH - 24 - y, last = Math.min(110, room * 0.3), rh = Math.min(72, (room - last - 22) / Math.max(1, it.length)), dh = it.length * rh + last + 22;
      ctx.save(); ctx.shadowColor = 'rgba(21,24,29,.2)'; ctx.shadowBlur = 32; ctx.shadowOffsetY = 12; rect(M, y, w - 2 * M, dh, '#F5F7FA'); ctx.restore(); const x = M + 24, ww = w - 2 * M - 48, nx = x + 106;
      it.forEach(([a, b], i) => { const cy = y + 8 + (i + 0.5) * rh; font(23, SERIF, 600); track(-0.03, 23); ctx.fillStyle = '#52575C'; ctx.fillText(plain(a), x, cy + 8, 98); track(0, 23); font(25, SERIF, 450, true); ctx.fillStyle = INK; ctx.fillText(plain(b), nx, cy + 8, ww - 106 - 44); ctx.strokeStyle = BLUE; ctx.lineWidth = 3.5; ctx.beginPath(); ctx.moveTo(x + ww - 26, cy + 1); ctx.lineTo(x + ww - 18, cy + 9); ctx.lineTo(x + ww - 2, cy - 9); ctx.stroke(); rect(x, y + 8 + (i + 1) * rh, ww, 1.5, 'rgba(21,24,29,.18)'); });
      const cy = y + 8 + it.length * rh + last / 2; font(31, SERIF, 600); track(-0.03, 31); ctx.fillStyle = '#2B6BDB'; const nm = Math.min(126, ctx.measureText(plain(c.number)).width); ctx.fillText(plain(c.number), x, cy + 9, 126); track(0, 31); font(27, SERIF, 500, true); ctx.fillStyle = INK; ctx.fillText(str(c.signText) || 'Add your name here', x + nm + 16, cy + 9, ww - nm - 16); rect(x, cy + 26, ww, 3, BLUE); foot(g);
    } else if (L === 'seats') {
      const over = !!(P && P.url), gg = GROUNDS.blue; rect(0, 0, w, h, BLUE);
      if (over) { pic(P, 0, 0, w, h); const q = ctx.createLinearGradient(0, 0, 0, h); [[0, 1], [0.36, 0.97], [0.56, 0.12], [0.78, 0.06], [1, 0.9]].forEach(([p, a]) => q.addColorStop(p, `rgba(58,122,232,${a})`)); ctx.fillStyle = q; ctx.fillRect(0, 0, w, h); }
      const cy = h + 185, y0 = h * 0.5; for (let r = 0; r < 9 && !over; r++) { const n = 26 + r * 3, R0 = 250 + r * 32; for (let i = 0; i < n; i++) { const a = Math.PI * (1.12 + 0.76 * i / (n - 1)), yy = cy + R0 * Math.sin(a), mine = r === 4 && i === 19; if (yy < y0 || yy > base - footH - 14) continue; ctx.save(); ctx.globalAlpha = mine ? 1 : 0.4 + 0.065 * r; const z = mine ? 20 : 12; rect(w / 2 + R0 * 1.02 * Math.cos(a) - z / 2, yy - z / 2, z, z, mine ? INK : '#fff'); ctx.restore(); } }
      stack(M, T0, w - 2 * M, y0 - T0 - 26, gg, { number: 136, max: 42, noLabel: true }); foot(gg);
    } else if (L === 'leaf') {
      pic(P, 0, 0, w, h); stack(M, h * 0.5, w - 2 * M, colH(h * 0.5), fg, { max: 46, at: 'bottom', noLabel: true, before: (y) => { const t = Math.max(0, y - 130); shade(0, t, w, h - t, [[0, 0], [130 / (h - t), 0.74], [1, 0.95]]); } });
      ctx.save(); ctx.translate(M + 112, T0 + 128); ctx.rotate(-0.052); ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 40; ctx.shadowOffsetY = 18; const lh = str(c.time) ? 256 : 226; rect(-112, -128, 224, lh, '#F5F7FA'); ctx.shadowColor = 'transparent'; rect(-112, -128, 224, 50, BLUE);
      const mid = (t, size, fam, weight, y, col, ls = 0) => { font(size, fam, weight); track(ls, size); const m = ctx.measureText(t).width, z = Math.min(1, 200 / m); ctx.fillStyle = col; ctx.save(); ctx.scale(z, 1); ctx.fillText(t, -m / 2 - ls * size / 2 * -1, y); ctx.restore(); track(0, size); };
      mid(plain(c.month), 24, SANS, 650, -95, '#fff'); mid(plain(c.day), 138, SERIF, 600, 52, INK, -0.06); if (str(c.time)) mid(plain(c.time), 21, SANS, 500, 104, '#52575C'); ctx.restore(); foot(fg);
    } else if (L === 'month') {
      rect(0, 0, w, h, g.bg); stack(M, T0, w - 2 * M, 118, g, { max: 46, min: 24, noLabel: true, noSub: true }); const [Y, m, day] = str(c.when).split('-').map(Number), pre = (new Date(Date.UTC(Y, m - 1, 1)).getUTCDay() + 6) % 7, N = new Date(Date.UTC(Y, m, 0)).getUTCDate(), wk = str(c.week).split(/\s+/), y = T0 + 140;
      font(21, SANS, 650); ctx.fillStyle = g.fg; ctx.fillText(plain(c.month), M, y + 16); const cw = (w - 2 * M + 6) / 7, rows = Math.ceil((pre + N) / 7), gy = y + 62, ch = Math.min(64, (base - footH - 22 - gy) / rows);
      const mid = (t, x, yy) => ctx.fillText(t, x - ctx.measureText(t).width / 2, yy); font(17, SANS, 600); ctx.fillStyle = g.mu; for (let i = 0; i < 7; i++) mid(wk[i] || '', M + i * cw + cw / 2 - 3, y + 48);
      const cell = (d, on) => { const i = pre + d - 1, x = M + (i % 7) * cw, yy = gy + Math.floor(i / 7) * ch, e = on ? 9 : 0; if (on) { ctx.save(); ctx.shadowColor = 'rgba(21,24,29,.3)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6; rect(x - e, yy - e, cw - 6 + 2 * e, ch - 6 + 2 * e, g.bg === BLUE ? INK : BLUE); ctx.restore(); } else { ctx.save(); ctx.globalAlpha = 0.16; ctx.strokeStyle = g.fg; ctx.lineWidth = 1.5; ctx.strokeRect(x, yy, cw - 6, ch - 6); ctx.restore(); } ctx.save(); font(on ? 34 : 22, SERIF, on ? 700 : 500); ctx.fillStyle = on ? '#fff' : g.fg; if (d < day) ctx.globalAlpha = 0.4; mid(String(d), x + (cw - 6) / 2, yy + (ch - 6) / 2 + (on ? 12 : 8)); ctx.restore(); };
      for (let d = 1; d <= N; d++) if (d !== day) cell(d); if (day >= 1 && day <= N) cell(day, true); foot(g);
    } else if (L === 'days') {
      const over = !!(P && P.url), gg = over ? fg : g; rect(0, 0, w, h, g.bg); if (over) { pic(P, 0, 0, w, h); rect(0, 0, w, h, 'rgba(12,15,19,.6)'); } const ds = [...plain(c.number)].slice(0, 3), bh = Math.round(Math.min(270, h * 0.4)), bw = ds.length === 1 ? 227 : Math.min(227, (w - 2 * M - 14 * (ds.length - 1)) / ds.length);
      ds.forEach((d, i) => { const x = M + i * (bw + 14); ctx.save(); ctx.shadowColor = 'rgba(12,15,19,.35)'; ctx.shadowBlur = 28; ctx.shadowOffsetY = 12; rect(x, T0, bw, bh, gg.bg === INK || over ? '#F5F7FA' : INK); ctx.restore(); const sz = Math.min(250, bw * 1.18); font(sz, SERIF, 600); ctx.fillStyle = gg.bg === INK || over ? INK : LIGHT; ctx.fillText(d, x + (bw - ctx.measureText(d).width) / 2, T0 + bh / 2 + sz * 0.36); rect(x, T0 + bh / 2 - 2, bw, 4, over ? '#C4CBD5' : gg.bg === INK ? '#C4CBD5' : g.bg); });
      stack(M, T0 + bh + 28, w - 2 * M, colH(T0 + bh + 28), gg, { max: 48, noLabel: true }); foot(gg);
    } else if (L === 'closing') {
      rect(0, 0, w, h, g.bg); const r = Math.max(2, Math.min(100, num(c.elapsed) || 0)) / 100, y = base - footH - 104, ww = w - 2 * M; stack(M, T0, ww, y - T0 - 30, g, { max: 62, noLabel: true, subSize: 24 });
      const hot = g.bg === BLUE ? '#fff' : BLUE; rect(M, y + 15, ww * r, 16, g.fg); rect(M + ww * r, y, Math.max(8, ww * (1 - r)), 46, hot); font(19, SANS, 500); ctx.fillStyle = g.fg; ctx.fillText(plain(c.first), M, y + 74, ww * 0.6); const t = plain(c.second); ctx.fillText(t, w - M - Math.min(ww * 0.36, ctx.measureText(t).width), y + 74, ww * 0.36); foot(g);
    } else if (L === 'notice') {
      rect(0, 0, w, h, g.bg); const it = itemsOf(c.items).slice(0, 6), dw = 430, rh = 54, dh = 86 + it.length * rh + 18; ctx.save(); ctx.translate(w / 2, T0); ctx.rotate(0.022); ctx.shadowColor = 'rgba(21,24,29,.3)'; ctx.shadowBlur = 36; ctx.shadowOffsetY = 14; rect(-dw / 2, 0, dw, dh, '#F5F7FA'); ctx.shadowColor = 'transparent'; const x = -dw / 2 + 28, ww = dw - 56;
      font(30, SANS, 700); ctx.fillStyle = INK; ctx.fillText(plain(c.from), x, 54, ww); rect(x, 74, ww, 3, INK); it.forEach(([a, b], i) => { const yy = 82 + i * rh; font(21, SANS, 450); ctx.fillStyle = '#52575C'; ctx.fillText(plain(a), x, yy + 34, ww * 0.44); font(24, SERIF, 600); ctx.fillStyle = INK; const t = plain(b), m = Math.min(ww * 0.54, ctx.measureText(t).width); ctx.fillText(t, x + ww - m, yy + 35, ww * 0.54); if (i < it.length - 1) rect(x, yy + rh - 2, ww, 1.5, 'rgba(21,24,29,.15)'); }); ctx.restore();
      stack(M, T0 + dh + 34, w - 2 * M, colH(T0 + dh + 34), g, { max: 50, noLabel: true, noSub: true }); foot(g);
    } else if (L === 'doc') {
      const x = 60, dw = w - x - M, y0 = tall ? 120 : 40; rect(0, 0, w, h, g.bg); let sz = 28, a, b; do { a = small(plain(c.from), 17, dw - 60, 500); b = block(c.passage, { size: sz, fam: SERIF, weight: 450, lh: 1.42, ls: -0.01, ww: dw - 60, mark: 'rgba(66,133,244,.22)' }); sz--; } while (a.h + b.h + 60 > h * 0.5 && sz > 17);
      const dh = a.h + b.h + 58; if (dh > h * 0.56) fits = false; ctx.save(); ctx.shadowColor = 'rgba(21,24,29,.2)'; ctx.shadowBlur = 30; ctx.shadowOffsetY = 10; rect(x, y0, dw, dh, '#F5F7FA'); ctx.restore(); a.draw(x + 30, y0 + 24, '#52575C'); b.draw(x + 30, y0 + 34 + a.h, INK);
      stack(M, y0 + dh + 28, w - 2 * M, colH(y0 + dh + 28), g, { max: 46, noLabel: true }); foot(g);
    } else { // words only
      // A photo here is a quiet background, not the subject.
      const gg = P && P.url ? fg : g; rect(0, 0, w, h, g.bg); if (P && P.url) { pic(P, 0, 0, w, h); rect(0, 0, w, h, g.bg === BLUE ? 'rgba(38,92,196,.82)' : 'rgba(12,15,19,.74)'); }
      const gb = P && P.url && g.bg === BLUE ? { ...fg, btn: 'pale', bg: BLUE } : gg, ty = party(gg); stack(M, ty, w - 2 * M, colH(ty), gg, { max: c.italic ? 58 : 72, subSize: 23, fill: 0.94 }); foot(gb);
    }
    bar();
    const credits = [c.photo, c.photo2, c.photo3].map((p) => (p && p.url ? str(p.credit) : '')).filter(Boolean);
    if (credits.length) {
      // Small and level, always in the quiet margin under the logo (Chris, 22 Dec 2026): never sideways, never over the photo.
      const line = `${credits.every((x) => /^AI-generated/.test(x)) ? '' : 'Photo: '}${credits.join(' · ')}`;
      const cy = h - B0 - barH + (tall ? 26 : 21);
      let dark = true; // light words on a dark margin, dark words on a pale one
      try { const t = ctx.getTransform(), d = ctx.getImageData(Math.round((w - M - 40) * t.a + t.e), Math.round((cy - 4) * t.d + t.f), 1, 1).data; dark = 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2] < 150; } catch (e) { /* a picture from another site can block reading the canvas */ }
      ctx.save(); font(10, SANS, 400); ctx.textAlign = 'right'; ctx.fillStyle = dark ? 'rgba(241,244,248,.62)' : 'rgba(21,24,29,.6)';
      ctx.fillText(line, w - M, cy, w - 2 * M);
      ctx.restore();
    }
    ctx.restore();
    return { fits };
  }

  // What makes a one-off design ours (Chris, 22 Dec 2026: "use the general
  // principles to generate unique images").
  const UNIQUE = `- card { template: "free", unique: true, bg, layers [...] }, drawn in order on a page 100 wide and 125 tall (x, y, w, h and size in those units).
  Start from one idea that only fits THIS post (a number shown to scale, an empty chair, a door left open, a line that is crossed out, a photo cropped so the words answer it), then draw it simply. If the idea would suit any other post, find another.
  The house look: one photograph or one bold shape, one sentence, plenty of room. Headline in font "robotoserif", weight 560, sentence case, size 7 to 13, lh 1.1, italic true only for spoken words, scripture or prayer; everything else in "roboto", size 3.4 or more. Colours only #4285F4, #15181D, #F4F7FB, #E6ECF3, #CFDDF3 and #7FB0FF (light blue on dark). Square corners, square buttons (a rect with roboto weight 650 on it). Words over a photo sit on a dark grad. Edges stay clear: 6 at the sides and top, 5 at the bottom.
  Always a logo layer, w 17, bottom right, x 77, y 114 (variant "neg" on dark or blue, "pos" on pale), with nothing under it. With a photo, the card also carries credit: the credit that came with it. No capitals, stars, squiggles, doodles, pills, drop shadows, stacked panels, single-word headlines or text over a face. Words, numbers and quotes only from the post and its facts.
  Layers: {type:"photo",url,x,y,w,h,fx,fy,z,filter:"dark"} · {type:"rect",x,y,w,h,fill,opacity} · {type:"grad",x,y,w,h,from,to,dir:"down"|"right"} · {type:"line",x,y,w,h,color} · {type:"text",text,x,y,w,h,size,font,weight,color,italic,align,lh,valign:"top"|"middle"|"bottom"} · {type:"logo",x,y,w,variant}.`;

  // What the morning run and the desk's Claude buttons are told.
  const GUIDE = `- cgo (USE THIS: the approved designs, Chris 22 Dec 2026): layout + its fields. Layouts:
${Object.entries(LAYOUTS).map(([k, l]) => `  · ${k} (${l.use}): ${l.fields.join(', ')}${l.need.includes('photo') ? '; photo' : ['type', 'big', 'date', 'list', 'line', 'duo', 'cols', 'article', 'page', 'seats', 'days'].includes(k) ? '; photo optional' : ''}${k === 'trio' ? ', photo2, photo3' : k === 'duo' || k === 'cols' ? ', photo2' : k === 'page' ? '; paper = its id from engine_papers, or page {url} = the real page' : ''}. Headline up to ${l.max} characters`).join('\n')}
  Any layout also takes: ground "blue" | "ink" | "paper" | "tint"; italic true for spoken words, scripture and prayer; buttonStyle "solid" | "pale" | "dark" | "line" | "arrow" | "bar" | "sign" (a signature line; signText = "Add your name here" in the post's language, button = the count, e.g. "56,142 people have signed") | "link"; tall true for a 9:16 Story. full: at "top" puts the words above. items = one line each, "first | second" ("15 January | MPs vote", or for bars "UK | 24").
  cheer "confetti" | "rays" | "bunting" for victories and good news, on full, split, big, type and list: use it, these posts should celebrate. tag "Satire" (in the post's language) on every mock document or notice. The logo is small, in full colour or solid white; logo "faint" or "none" only where the post itself calls for it, such as mourning.
  A words-only card takes a photo as a quiet background: ask for one with photoNeed whenever a fitting picture is likely. Prayer, scripture and feasts: religious art of that story (a stained-glass window or a painting), chosen for the words; other remembrance: a different sombre picture each time. sheet: names in items only when the people agreed to be shown; otherwise write "Signed" in the post's language.
  Headlines are sentences in sentence case, never capitals, never one word, no hashtags. Words must come from the post and its facts; quotes word for word with name and role. Prayer and mourning cards carry no button. Photos: photo {url, fx, fy, z, alt, credit}; one wide photo across a carousel: the same photo on each slide with pan [slide index from 0, number of slides].`;

  return { LAYOUTS, LABELS, GROUNDS, BUTTONS, CHEER, LOGOS, GUIDE, UNIQUE, check, upgrade, wordsOf, altOf, sentence, onBrand, itemsOf, num, draw, quoted, scripture };
});
