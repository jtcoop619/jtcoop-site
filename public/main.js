/**
 * JTCOOP.com — Progressive enhancement for mobile navigation
 * and AI-agent-ready inquiry form wired to Cloudflare Worker /api/submit (Resend).
 */
(function () {
  'use strict';

  // Mobile navigation toggle (with Escape key dismissal)
  const menuToggle = document.getElementById('mobile-menu-toggle');
  const mobileMenu = document.getElementById('mobile-menu');

  function closeMobileMenu(restoreFocus) {
    if (!menuToggle || !mobileMenu) return;
    menuToggle.setAttribute('aria-expanded', 'false');
    mobileMenu.classList.add('hidden');
    if (restoreFocus) menuToggle.focus();
  }

  if (menuToggle && mobileMenu) {
    menuToggle.addEventListener('click', function () {
      const expanded = menuToggle.getAttribute('aria-expanded') === 'true';
      menuToggle.setAttribute('aria-expanded', String(!expanded));
      mobileMenu.classList.toggle('hidden');
    });

    mobileMenu.querySelectorAll('a').forEach(function (link) {
      link.addEventListener('click', function () {
        closeMobileMenu(false);
      });
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !mobileMenu.classList.contains('hidden')) {
        closeMobileMenu(true);
      }
    });
  }

  // Inquiry form handling -> POST /api/submit
  const form = document.getElementById('jtcoop-inquiry-form');
  const submitBtn = document.getElementById('submit-inquiry-btn');
  const statusRegion = document.getElementById('form-status');
  const confirmationCard = document.getElementById('form-confirmation');
  const confirmationMessage = document.getElementById('confirmation-message');
  const summaryPre = document.getElementById('submission-summary');
  const resetBtn = document.getElementById('reset-form-btn');

  if (!form) return;

  function clearFieldError(input) {
    input.removeAttribute('aria-invalid');
    const errEl = document.getElementById(input.id + '-error');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }
  }

  function showFieldError(input, message) {
    input.setAttribute('aria-invalid', 'true');
    const errEl = document.getElementById(input.id + '-error');
    if (errEl) {
      errEl.textContent = message;
      errEl.classList.remove('hidden');
    }
  }

  function formatPhoneInput(rawValue) {
    const trimmed = rawValue.trim();
    if (!trimmed) return '';
    // Preserve explicit international numbers starting with +
    if (trimmed.startsWith('+')) {
      return '+' + trimmed.slice(1).replace(/[^\d\s().-]/g, '');
    }
    let digits = trimmed.replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('1')) {
      digits = digits.slice(1);
    }
    if (digits.length <= 3) return digits;
    if (digits.length <= 6) return '(' + digits.slice(0, 3) + ') ' + digits.slice(3);
    return '(' + digits.slice(0, 3) + ') ' + digits.slice(3, 6) + '-' + digits.slice(6, 10);
  }

  function validateForm() {
    let firstInvalid = null;
    const requiredIds = [
      { id: 'contact-name', label: 'Please enter your name.' },
      { id: 'contact-company', label: 'Please enter your company name.' },
      { id: 'contact-trade', label: 'Please select your trade or specialty.' },
      { id: 'contact-email', label: 'Please enter your email address.' },
      { id: 'contact-details', label: 'Please share a few details about your project or question.' }
    ];

    requiredIds.forEach(function (item) {
      const el = document.getElementById(item.id);
      if (!el) return;
      clearFieldError(el);
      if (!el.value || !el.value.trim()) {
        showFieldError(el, item.label);
        if (!firstInvalid) firstInvalid = el;
      }
    });

    const emailEl = document.getElementById('contact-email');
    if (emailEl && emailEl.value.trim()) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailEl.value.trim())) {
        showFieldError(emailEl, 'Please enter a valid email address.');
        if (!firstInvalid) firstInvalid = emailEl;
      }
    }

    const phoneEl = document.getElementById('contact-phone');
    if (phoneEl) {
      clearFieldError(phoneEl);
      const rawPhone = phoneEl.value.trim();
      if (rawPhone) {
        const digitCount = rawPhone.replace(/\D/g, '').length;
        if (digitCount < 10 || digitCount > 15) {
          showFieldError(phoneEl, 'Please enter a valid 10-digit phone number, or leave it blank.');
          if (!firstInvalid) firstInvalid = phoneEl;
        } else {
          phoneEl.value = formatPhoneInput(rawPhone);
        }
      }
    }

    const domainEl = document.getElementById('contact-domain');
    if (domainEl) {
      clearFieldError(domainEl);
      const raw = domainEl.value.trim();
      if (raw) {
        const normalized = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw;
        try {
          const parsed = new URL(normalized);
          if (!parsed.hostname.includes('.')) throw new Error('Invalid domain');
          domainEl.value = normalized;
        } catch (_) {
          showFieldError(domainEl, 'Please enter a valid domain URL (for example, https://yourcompany.com).');
          if (!firstInvalid) firstInvalid = domainEl;
        }
      }
    }

    if (firstInvalid) {
      firstInvalid.focus();
      return false;
    }
    return true;
  }

  const phoneInput = document.getElementById('contact-phone');
  if (phoneInput) {
    phoneInput.addEventListener('input', function () {
      const formatted = formatPhoneInput(phoneInput.value);
      if (phoneInput.value !== formatted) {
        phoneInput.value = formatted;
      }
    });
    phoneInput.addEventListener('blur', function () {
      phoneInput.value = formatPhoneInput(phoneInput.value);
    });
  }

  form.querySelectorAll('input, select, textarea').forEach(function (field) {
    field.addEventListener('input', function () { clearFieldError(field); });
    field.addEventListener('change', function () { clearFieldError(field); });
  });

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (statusRegion) {
      statusRegion.textContent = '';
      statusRegion.classList.add('hidden');
    }

    if (!validateForm()) return;

    const payload = {
      name: document.getElementById('contact-name').value.trim(),
      company: document.getElementById('contact-company').value.trim(),
      trade_specialty: document.getElementById('contact-trade').value.trim(),
      domain_url: document.getElementById('contact-domain').value.trim(),
      email: document.getElementById('contact-email').value.trim(),
      phone: (document.getElementById('contact-phone') && document.getElementById('contact-phone').value.trim()) || '',
      project_details: document.getElementById('contact-details').value.trim(),
      website: (document.getElementById('website') && document.getElementById('website').value) || ''
    };

    const summaryLines = [
      'Name: ' + payload.name,
      'Company: ' + payload.company,
      'Trade / Specialty: ' + payload.trade_specialty,
      'Existing Domain: ' + (payload.domain_url || 'Not provided'),
      'Email: ' + payload.email,
      'Phone: ' + (payload.phone || 'Not provided'),
      'Details:',
      payload.project_details
    ].join('\n');

    const endpoint = form.getAttribute('action') || '/api/submit';

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending...';
    }

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      const result = await res.json().catch(function () { return {}; });
      if (!res.ok || !result.ok) {
        throw new Error(result.error || 'Unable to send your inquiry right now. Please try again or email hello@jtcoop.com.');
      }

      if (confirmationMessage) {
        confirmationMessage.textContent = result.autoReplySent
          ? 'Your message has been received. We have sent a confirmation email to ' + payload.email + ' and will follow up shortly.'
          : 'Your message has been received by JTCOOP.com. We will review your note and follow up shortly.';
      }

      if (summaryPre) summaryPre.textContent = summaryLines;
      form.classList.add('hidden');
      if (confirmationCard) {
        confirmationCard.classList.remove('hidden');
        confirmationCard.focus();
      }
      form.reset();
    } catch (err) {
      if (statusRegion) {
        statusRegion.textContent = err.message || 'Something went wrong. Please try again or email hello@jtcoop.com.';
        statusRegion.classList.remove('hidden');
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Submit Inquiry';
      }
    }
  });

  if (resetBtn && confirmationCard) {
    resetBtn.addEventListener('click', function () {
      confirmationCard.classList.add('hidden');
      form.classList.remove('hidden');
      if (statusRegion) {
        statusRegion.textContent = '';
        statusRegion.classList.add('hidden');
      }
      const nameInput = document.getElementById('contact-name');
      if (nameInput) nameInput.focus();
    });
  }
})();
