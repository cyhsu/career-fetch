// Native, single-page review only. No page scripts, redirects, subresources,
// form actions or button/keyboard actions. A hosted widget needs its own adapter.
import { MAX_QUESTIONS } from '../../web/src/lib/apply/questions.mjs';

async function describe(element) {
  const clean = text => (text ?? '').replace(/\s+/gu, ' ').trim();
  const referenced = name => (element.getAttribute(name) ?? '').split(/\s+/u)
    .filter(Boolean).map(id => clean(document.getElementById(id)?.textContent));
  const labels = Array.from(element.labels ?? [], label => {
    const copy = label.cloneNode(true);
    copy.querySelectorAll('input,select,textarea').forEach(node => node.remove());
    return clean(copy.textContent);
  });
  const names = [...labels, ...referenced('aria-labelledby'), clean(element.getAttribute('aria-label'))];
  const hints = [...names, ...referenced('aria-describedby'), clean(element.placeholder), clean(element.title)];
  const label = names.find(Boolean) ?? '';
  const type = element.tagName === 'SELECT' ? 'select' : element.type;
  const selected = type === 'select' && element.selectedOptions[0];
  let options = null;
  let attachment = null;
  if (type === 'select') {
    const choices = Array.from(element.options);
    hints.push(...choices.map(o => clean(o.label)));
    options = choices.filter(o => !o.matches(':disabled') && o.value !== '').map(o => clean(o.label));
  } else if (type === 'file' && element.files.length === 1) {
    const hash = await crypto.subtle.digest('SHA-256', await element.files[0].arrayBuffer());
    attachment = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  }
  return {
    label, type, hints, options, attachment,
    maxLength: element.maxLength >= 0 ? element.maxLength : null,
    required: element.required || element.getAttribute('aria-required') === 'true',
    invalid: !element.validity.valid || element.getAttribute('aria-invalid') === 'true',
    unsupported: !element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
      element.matches(':disabled') || element.readOnly || element.multiple ||
      !['text', 'textarea', 'email', 'url', 'number', 'tel', 'date', 'select', 'file', 'password'].includes(type) ||
      (options && (!options.length || new Set(options).size !== options.length)),
    placeholderSelected: type === 'select' && (!selected || selected.matches(':disabled') || !selected.value),
    value: type === 'select' ? clean(selected?.label) : ['file', 'password'].includes(type) ? null : element.value,
  };
}

/** Used only with the fresh scoped browser owned by prepareHandoff. */
export async function readNativeForm(browser, url, counts) {
  const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const target = new URL(url);
  target.hash = '';
  let opened = false;
  await context.route('**/*', async route => {
    const request = route.request();
    if (opened || request.url() !== target.href || request.method() !== 'GET' ||
        !request.isNavigationRequest() || request.frame() !== page.mainFrame()) {
      if (request.isNavigationRequest() || request.method() !== 'GET') counts.submitRequests++;
      return route.abort();
    }
    opened = true;
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: 10000 });
      const contentType = response.headers()['content-type'];
      const html = response.status() === 200 && /^text\/html\b/i.test(contentType);
      return await route.fulfill({
        status: html ? 200 : [401, 403].includes(response.status()) ? 401 : 503,
        contentType: html ? contentType : 'text/plain', body: html ? await response.body() : '',
        headers: { 'content-security-policy': "default-src 'none'; form-action 'none'; base-uri 'none'" },
      });
    } catch {
      return route.abort();
    }
  });
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
  if (response?.status() === 401) return { reason: 'login' };
  if (!response?.ok()) return { reason: 'form_unavailable' };
  await page.evaluate(() => {
    window.submitEvents = 0;
    document.addEventListener('submit', event => {
      window.submitEvents++;
      event.preventDefault();
    }, true);
  });

  async function read() {
    if (page.isClosed() || page.url() !== url) return { reason: 'session_expired' };
    const reason = await page.evaluate(() => {
      if (document.querySelector('input[type=password]') ||
          /^(?:(?:log in|sign in|login)\b|登入)/i.test(document.querySelector('h1')?.textContent.trim() ?? '')) return 'login';
      if (/\bsession (?:has )?expired\b|工作階段已過期/i.test(document.body.innerText)) return 'session_expired';
      if (document.forms.length !== 1 || document.querySelector('iframe,[contenteditable=true],[role=combobox]')) {
        return 'unsupported_form';
      }
    });
    if (reason) return { reason };
    const controls = await page.$$('input:not([type=hidden],[type=button],[type=reset],[type=submit],[type=image]),select,textarea');
    if (!controls.length || controls.length > MAX_QUESTIONS + 1) return { reason: 'unsupported_form' };
    const fields = [];
    for (const control of controls) {
      if (!await control.evaluate(el => el.form === document.forms[0])) return { reason: 'unsupported_form' };
      const field = await control.evaluate(describe);
      fields.push({ ...field, control });
    }
    counts.submitEvents = await page.evaluate(() => window.submitEvents);
    if (counts.submitEvents !== 0 || counts.submitRequests !== 0) return { reason: 'session_expired' };
    return { fields, sessionValid: true };
  }

  async function fill(fields, answers, pdf) {
    for (const { question, answer } of answers) {
      const { control, type } = fields.find(f => f.label === question);
      if (type === 'select') await control.selectOption({ label: answer });
      else await control.fill(answer);
    }
    await fields.find(f => f.type === 'file').control.setInputFiles(pdf);
    counts.submitEvents = await page.evaluate(() => window.submitEvents);
  }

  return { read, fill };
}
