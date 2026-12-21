// A legend names the group, not each member. Only inherit it when the
// entire group is a plain visible legend and a single unnamed native select.
function singleSelectLegend(select) {
  const group = select.parentElement;
  const legend = group?.firstElementChild;
  const strayText = node => Array.from(node.childNodes).some(child => child.nodeType === 3 && child.textContent.trim());
  if (group?.tagName !== 'FIELDSET' || group.children.length !== 2 ||
      legend.tagName !== 'LEGEND' || legend.children.length ||
      group.parentElement?.closest('fieldset') || select.labels.length ||
      select.closest('[hidden],[inert],[aria-hidden=true],[aria-disabled=true]') ||
      !legend.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
      strayText(group) || strayText(select)) return null;

  // Do not discard competing names, group instructions or custom widget
  // semantics. Playwright selects by label, including disabled duplicates.
  const extra = (el, allowed = []) => el.getAttributeNames().some(key =>
    !['id', 'class', ...allowed].includes(key));
  if (extra(group, ['name']) || extra(legend) || extra(select, ['name', 'required', 'aria-required'])) return null;
  const labels = new Set();
  const values = new Set();
  for (const option of select.children) {
    if (option.tagName !== 'OPTION' || option.children.length ||
        extra(option, ['value', 'selected', 'disabled']) || !option.label.trim() ||
        (option.value !== '' && !option.value.trim()) ||
        labels.has(option.label) || values.has(option.value)) return null;
    labels.add(option.label);
    values.add(option.value);
  }
  return legend.textContent.replace(/\s+/gu, ' ').trim();
}

/** Run on both T08 reads; never persist a DOM position or change the page. */
export async function readHandoffFields(session, formVariant) {
  const snapshot = await session.read();
  if (snapshot.reason || formVariant !== 'legend-select') return snapshot;
  const fields = [];
  // Even a résumé control can precede a same-named question in the DOM.
  const key = label => label.normalize('NFKC').toLowerCase();
  const names = new Set(snapshot.fields.map(field => key(field.label)));
  for (const field of snapshot.fields) {
    if (field.type !== 'select' || field.label || field.unsupported) {
      fields.push(field);
      continue;
    }
    const label = await field.control.evaluate(singleSelectLegend);
    if (!label) fields.push(field);
    else {
      fields.push({ ...field, label, unsupported: names.has(key(label)) });
      names.add(key(label));
    }
  }
  return { ...snapshot, fields };
}
