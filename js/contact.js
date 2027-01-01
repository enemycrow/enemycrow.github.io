// JavaScript para la página de Contacto y Newsletter sin Firebase
const getTrustedTypesPolicy = () => {
  if (!window.trustedTypes) return null;
  if (window.__trustedTypesPolicy) return window.__trustedTypesPolicy;
  try {
    window.__trustedTypesPolicy = window.trustedTypes.createPolicy('default', {
      createHTML: (input) => input,
      createScriptURL: (input) => input
    });
  } catch (error) {
    window.__trustedTypesPolicy = null;
  }
  return window.__trustedTypesPolicy;
};

document.documentElement.classList.add('js-ready');
document.addEventListener('DOMContentLoaded', () => {
  const forms = [
    { id: 'contactForm', action: 'submit', endpoint: '/api/submit.php',
      success: '¡Mensaje enviado con éxito! Te responderemos lo antes posible.' },
    { id: 'newsletterForm', action: 'newsletter', endpoint: '/api/newsletter.php',
      success: '¡Gracias por suscribirte! Pronto recibirás tu primer newsletter.' }
  ].map(spec => ({
    ...spec,
    form: document.getElementById(spec.id),
    status: document.getElementById(spec.id + 'Status')
  })).filter(spec => spec.form && spec.status);

  let siteKey = '';
  let captchaReady = false;

  function showStatus(spec, message, type = '') {
    const base = spec.id === 'newsletterForm' ? 'newsletter__message' : 'contact-form__message';
    spec.status.className = type ? base + ' ' + base + '--' + type : '';
    spec.status.style.display = 'block';
    spec.status.style.marginTop = '0.75rem';
    spec.status.textContent = message;
  }

  function validateForm(form) {
    if (!form.reportValidity()) return false;
    return Array.from(form.querySelectorAll('input[required]:not([type="checkbox"]), textarea[required], select[required]'))
      .every(input => input.value.trim());
  }

  function withTimeout(promise, timeoutMs = 12000) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Tiempo de espera agotado')), timeoutMs); })
    ]).finally(() => clearTimeout(timer));
  }

  // Register the guards before starting any asynchronous work. Always prevent
  // native navigation; no personal data is sent until reCAPTCHA returns a token.
  forms.forEach(spec => {
    const fieldset = spec.form.querySelector('fieldset');
    if (!fieldset) return;
    let busy = false;
    showStatus(spec, 'Preparando la verificación de seguridad…');
    spec.form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      if (!captchaReady) {
        showStatus(spec, 'La verificación de seguridad aún no está disponible. No se ha enviado información.', 'error');
        return;
      }
      if (!validateForm(spec.form)) {
        showStatus(spec, 'Por favor, completa todos los campos requeridos correctamente.', 'error');
        return;
      }

      // Capture the entered values before disabling the controls against
      // repeated clicks or changes while the request is pending.
      const formData = new FormData(spec.form);
      busy = true;
      fieldset.disabled = true;
      spec.form.setAttribute('aria-busy', 'true');
      showStatus(spec, 'Verificando…');
      let token;
      try {
        token = await withTimeout(window.grecaptcha.execute(siteKey, { action: spec.action }));
        if (typeof token !== 'string' || !token.trim()) throw new Error('Token vacío');
      } catch (_) {
        showStatus(spec, 'No pudimos completar la verificación de seguridad. No se ha enviado información. Inténtalo de nuevo.', 'error');
        fieldset.disabled = false;
        busy = false;
        spec.form.removeAttribute('aria-busy');
        return;
      }

      try {
        formData.set('token', token);
        showStatus(spec, 'Enviando…');
        const response = await fetch(spec.endpoint, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          body: formData
        });
        const data = await response.json();
        if (!response.ok || data.ok !== true) throw new Error('Envío no confirmado');
        spec.form.reset();
        showStatus(spec, spec.success, 'success');
      } catch (_) {
        // Do not claim data was not sent: the server could have received it
        // and the response may have failed. Keep entered values for the user.
        showStatus(spec, 'No pudimos confirmar el envío. Inténtalo nuevamente más tarde.', 'error');
      } finally {
        fieldset.disabled = false;
        busy = false;
        spec.form.removeAttribute('aria-busy');
      }
    });
  });

  const getSiteKeyFromPage = () => {
    const meta = document.querySelector('meta[name="recaptcha-site-key"]');
    if (meta && meta.content) return meta.content.trim();
    if (typeof window.RECAPTCHA_SITE_KEY === 'string' && window.RECAPTCHA_SITE_KEY.trim()) {
      return window.RECAPTCHA_SITE_KEY.trim();
    }
    return '';
  };

  async function fetchJsonSiteKey(url) {
    try {
      const response = await withTimeout(fetch(url, { cache: 'no-store' }));
      if (!response.ok || !(response.headers.get('content-type') || '').toLowerCase().includes('application/json')) return '';
      const data = await withTimeout(response.json());
      return typeof data.siteKey === 'string' ? data.siteKey.trim() : '';
    } catch (_) {
      return '';
    }
  }

  async function prepareCaptcha() {
    if (!forms.length) return;
    try {
      siteKey = getSiteKeyFromPage()
        || await fetchJsonSiteKey('/api/recaptcha-site-key.json')
        || await fetchJsonSiteKey('/api/recaptcha-site-key.php');
      if (!siteKey) throw new Error('Clave reCAPTCHA no recibida');

      await withTimeout(new Promise((resolve, reject) => {
        const script = document.createElement('script');
        const url = 'https://www.google.com/recaptcha/api.js?render=' + encodeURIComponent(siteKey);
        const policy = getTrustedTypesPolicy();
        script.src = policy ? policy.createScriptURL(url) : url;
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      }));
      if (typeof window.grecaptcha?.ready !== 'function') throw new Error('reCAPTCHA no disponible');
      await withTimeout(new Promise(resolve => window.grecaptcha.ready(resolve)));
      if (typeof window.grecaptcha.execute !== 'function') throw new Error('reCAPTCHA no disponible');

      captchaReady = true;
      forms.forEach(spec => {
        const fieldset = spec.form.querySelector('fieldset');
        if (fieldset) fieldset.disabled = false;
        showStatus(spec, '');
      });
    } catch (_) {
      forms.forEach(spec => showStatus(spec, 'No pudimos cargar la verificación de seguridad. Recarga la página; no se ha enviado información.', 'error'));
    }
  }

  // The submission guard is already installed, even if initialization stalls.
  void prepareCaptcha();

  // --- Acordeón de FAQ ---
  const faqQuestions = document.querySelectorAll('.faq__question');
  const faqItems = document.querySelectorAll('.faq__item');

  if (faqQuestions.length > 0) {
    faqQuestions.forEach(question => {
      question.addEventListener('click', function () {
        const faqItem = this.parentElement;
        faqItem.classList.toggle('faq__item--active');
        faqItems.forEach(item => {
          if (item !== faqItem) item.classList.remove('faq__item--active');
        });
      });
    });
  }

  // --- Animación para elementos al hacer scroll ---
  const scrollElements = document.querySelectorAll('.contact-method, .newsletter__feature, .faq__item');

  // Al cargar: elementos ya visibles en viewport se revelan sin animación
  scrollElements.forEach(element => {
    if (element.getBoundingClientRect().top < window.innerHeight) {
      element.style.opacity = '1';
    }
  });

  const animateOnScroll = function () {
    scrollElements.forEach(element => {
      if (element.classList.contains('fade-in') || element.style.opacity === '1') return;
      const elementPosition = element.getBoundingClientRect().top;
      const screenPosition = window.innerHeight / 1.2;
      if (elementPosition < screenPosition) {
        element.classList.add('fade-in');
      }
    });
  };
  const throttledContactScroll = window.SiteUtils
    ? window.SiteUtils.throttle(animateOnScroll, 100)
    : animateOnScroll;
  window.addEventListener('scroll', throttledContactScroll);

});
