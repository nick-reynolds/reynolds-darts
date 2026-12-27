/** Build an element: h('button.primary', { onclick }, 'Start'). Text is never parsed as HTML. */
export function h(spec, props, ...children) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (props != null && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) { children.unshift(props); props = null; }
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'selected') el[k] = v;
    else if (k === 'class') el.className += ` ${v}`;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false).map((c) => (c instanceof Node ? c : String(c))));
  return el;
}
export function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

let timer;
export function toast(text, ms = 2600) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('show'), ms);
}

/** Ask a question with buttons. Resolves to the chosen value, or undefined if dismissed. */
export function ask(title, options, { note, wide } = {}) {
  return new Promise((done) => {
    let picked;
    const box = h('dialog', { 'aria-label': title },
      h('h2', title), note && h('p.dim', note),
      h('div', { class: wide ? 'stack' : 'choices' }, options.map((o) =>
        h('button', { type: 'button', class: o.class || '', onclick: () => { picked = o.value; box.close(); } }, o.label))));
    box.addEventListener('close', () => { box.remove(); done(picked); });
    box.addEventListener('click', (e) => { if (e.target === box) box.close(); });
    document.body.append(box);
    box.showModal();
  });
}
export const confirmBox = (title, note, yes) =>
  ask(title, [{ label: yes, value: true, class: 'danger' }, { label: 'Cancel', value: false }], { note, wide: true }).then(Boolean);

export function askText(title, value, yes) {
  return new Promise((done) => {
    let out;
    const input = h('input', { type: 'text', maxlength: 24, value, 'aria-label': title, autocomplete: 'off' });
    const box = h('dialog', { 'aria-label': title }, h('form', {
      onsubmit: (e) => { e.preventDefault(); out = input.value; box.close(); },
    }, h('h2', title), input, h('div.stack', h('button.primary', { type: 'submit' }, yes), h('button', { type: 'button', onclick: () => box.close() }, 'Cancel'))));
    box.addEventListener('close', () => { box.remove(); done(out); });
    document.body.append(box);
    box.showModal();
    input.select();
  });
}

/** A row of options where one is chosen. */
export function segmented(label, options, value, onpick) {
  return h('div.seg', { role: 'group', 'aria-label': label }, options.map(([v, text]) =>
    h('button', { type: 'button', 'aria-pressed': String(v === value), onclick: () => onpick(v) }, text)));
}

export const fmt = (n, places = 1) => (n == null ? '–' : n.toFixed(places));
export const pct = (n) => (n == null ? '–' : `${Math.round(n)}%`);
export const when = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
export const describe = (c) => `${c.start}, ${[c.in !== 'single' && `${c.in} in`, c.out === 'single' ? 'straight out' : `${c.out} out`].filter(Boolean).join(', ')}, ${c.format === 'best' ? 'best of' : 'first to'} ${c.legs}`;
