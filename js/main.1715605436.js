// js/main.js

// Utilidades compartidas — disponibles globalmente para todos los scripts de la página
window.SiteUtils = (function () {
  'use strict';
  function debounce(fn, delay) {
    var timer;
    return function () {
      var args = arguments, ctx = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(ctx, args); }, delay);
    };
  }
  function throttle(fn, limit) {
    var last = 0;
    return function () {
      var now = Date.now();
      if (now - last >= limit) { last = now; fn.apply(this, arguments); }
    };
  }
  return { debounce: debounce, throttle: throttle };
})();

// Activar el latido de Sylvora entre las 00:00 y 03:00
const activarLatidoDeSylvora = () => {
  const ahora = new Date();
  const hora = ahora.getHours();
  if (hora >= 0 && hora <= 3) { // Solo entre 00:00 y 03:00
    document.querySelectorAll('[data-sylvora-latido="true"]').forEach(el => {
      el.classList.add('latido-activo');
    });
  }
};

activarLatidoDeSylvora();

// JavaScript principal para todas las páginas
(function (window, document) {

    function setupMobileNavigation() {
        const mobileMenu = document.querySelector('.mobile-menu');
        const navLinks = document.querySelector('.nav-links');
        if (!mobileMenu || !navLinks || mobileMenu.dataset.navReady) return;

        mobileMenu.dataset.navReady = 'true';
        const navId = navLinks.id || 'primary-navigation';
        navLinks.id = navId;
        mobileMenu.setAttribute('aria-controls', navId);
        mobileMenu.setAttribute('aria-expanded', 'false');
        const openLabel = mobileMenu.getAttribute('aria-label') || 'Abrir menú';
        const navbar = mobileMenu.closest('.navbar') || navLinks.parentElement;
        const isMobile = () => window.innerWidth <= 768;
        const isOpen = () => mobileMenu.getAttribute('aria-expanded') === 'true';
        let wasMobile = isMobile();

        // Las páginas antiguas usan div[role=button]; los botones nativos ya
        // gestionan Enter/Espacio sin que sea necesario duplicar los eventos.
        if (mobileMenu.tagName !== 'BUTTON') {
            mobileMenu.setAttribute('role', 'button');
            mobileMenu.setAttribute('tabindex', '0');
            mobileMenu.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    if (!event.repeat && event.key === 'Enter') mobileMenu.click();
                }
            });
            mobileMenu.addEventListener('keyup', event => {
                if (event.key === ' ') {
                    event.preventDefault();
                    mobileMenu.click();
                }
            });
        }

        const closeMobileMenu = (returnFocus = false) => {
            if (returnFocus) {
                mobileMenu.focus();
            }
            document.dispatchEvent(new CustomEvent('closeNavSubmenus'));
            navLinks.classList.remove('active');
            mobileMenu.setAttribute('aria-expanded', 'false');
            mobileMenu.setAttribute('aria-label', openLabel);
        };

        mobileMenu.addEventListener('click', () => {
            if (!isMobile()) return;
            if (isOpen()) {
                closeMobileMenu(true);
            } else {
                navLinks.classList.add('active');
                mobileMenu.setAttribute('aria-expanded', 'true');
                mobileMenu.setAttribute('aria-label', 'Cerrar menú');
            }
        });

        navLinks.addEventListener('click', event => {
            if (isMobile() && event.target.closest('a')) closeMobileMenu(navLinks.contains(document.activeElement));
        });

        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && !event.defaultPrevented && isMobile() && isOpen()) {
                event.preventDefault();
                closeMobileMenu(true);
            }
        });

        // El panel no es modal: al pasar con Tab al contenido se cierra.
        navbar.addEventListener('focusout', event => {
            if (isMobile() && isOpen() && event.relatedTarget && !navbar.contains(event.relatedTarget)) {
                closeMobileMenu();
            }
        });

        window.addEventListener('resize', () => {
            const mobile = isMobile();
            if (mobile !== wasMobile) {
                wasMobile = mobile;
                if (mobile && navLinks.contains(document.activeElement)) mobileMenu.focus();
                closeMobileMenu();
            }
        });
    }

    function setupNavigationSubmenus() {
        const entries = Array.from(document.querySelectorAll('.nav-item--has-submenu'))
            .filter(item => !item.hasAttribute('data-nav-managed'))
            .map((item, index) => {
                const toggle = item.querySelector('.nav-link--toggle');
                const submenu = item.querySelector('.nav-submenu');
                if (!toggle || !submenu) return null;

                if (!submenu.id) submenu.id = `nav-submenu-${index + 1}`;
                toggle.setAttribute('aria-controls', submenu.id);
                item.setAttribute('data-nav-managed', 'true');
                return { item, toggle, submenu, mode: null, closeTimer: null };
            }).filter(Boolean);

        if (!entries.length) return;
        const isDesktop = () => window.innerWidth > 768;
        let wasDesktop = isDesktop();

        const cancelClose = entry => {
            if (entry.closeTimer !== null) clearTimeout(entry.closeTimer);
            entry.closeTimer = null;
        };

        // Una sola fuente de verdad para la visibilidad, el foco y ARIA.
        // mode: hover (transitorio), click (fijado), null (cerrado).
        const setState = (entry, mode, restoreFocus = true) => {
            cancelClose(entry);
            const expanded = mode !== null;
            if (!expanded && restoreFocus && entry.submenu.contains(document.activeElement)) entry.toggle.focus();
            entry.mode = mode;
            entry.toggle.setAttribute('aria-expanded', String(expanded));
            entry.submenu.hidden = !expanded;
            entry.submenu.classList.toggle('nav-submenu--open', expanded);
            entry.submenu.setAttribute('aria-hidden', String(!expanded));
        };

        const closeAll = exception => {
            entries.forEach(entry => {
                if (entry !== exception) setState(entry, null);
            });
        };

        const open = (entry, mode) => {
            closeAll(entry);
            setState(entry, mode);
        };

        entries.forEach(entry => {
            const { item, toggle, submenu } = entry;
            setState(entry, null);

            toggle.addEventListener('click', event => {
                // Llegar al botón con ratón abre temporalmente; el primer clic
                // fija ese menú y el segundo lo cierra. Enter/Espacio alternan.
                if (!entry.mode || (entry.mode === 'hover' && event.detail > 0)) {
                    open(entry, 'click');
                } else {
                    setState(entry, null);
                }
            });

            item.addEventListener('keydown', event => {
                if (event.key === 'Escape' && entry.mode) {
                    event.preventDefault();
                    event.stopPropagation();
                    setState(entry, null);
                    toggle.focus();
                }
            });

            item.addEventListener('pointerenter', event => {
                if (!isDesktop() || event.pointerType !== 'mouse') return;
                cancelClose(entry);
                // No arrebatar el foco a una persona que navega otro submenú.
                if (entries.some(other => other !== entry && other.submenu.contains(document.activeElement))) return;
                if (!entry.mode) open(entry, 'hover');
            });

            item.addEventListener('pointerleave', event => {
                if (!isDesktop() || event.pointerType !== 'mouse' || entry.mode !== 'hover') return;
                cancelClose(entry);
                entry.closeTimer = setTimeout(() => {
                    if (entry.mode === 'hover' && !submenu.contains(document.activeElement)) setState(entry, null);
                }, 300);
            });

            item.addEventListener('focusout', event => {
                if (event.relatedTarget && !item.contains(event.relatedTarget)) setState(entry, null, false);
            });
        });

        document.addEventListener('click', event => {
            if (!event.target.closest('.nav-item--has-submenu')) closeAll();
        });
        // Escape también descarta un menú abierto únicamente por hover,
        // sin requerir que el usuario mueva el foco al menú.
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && !event.defaultPrevented) closeAll();
        });
        document.addEventListener('closeNavSubmenus', () => closeAll());

        window.addEventListener('resize', () => {
            const desktop = isDesktop();
            if (desktop !== wasDesktop) {
                wasDesktop = desktop;
                closeAll();
            }
        });
    }

    function setupAnimateOnScroll() {
        const animateOnScroll = function () {
            const screenPosition = window.innerHeight / 1.2;
            document.querySelectorAll('.fade-in, .slide-in-left, .slide-in-right').forEach(element => {
                if (element.getBoundingClientRect().top < screenPosition) {
                    element.style.opacity = '1';
                    element.style.transform = 'translateY(0)';
                }
            });
        };
        animateOnScroll();
        const throttledAnimate = window.SiteUtils.throttle(animateOnScroll, 100);
        window.addEventListener('scroll', throttledAnimate);
    }

    function setupFooterNewsletterForm() {
        const footerNewsletterForms = document.querySelectorAll('.footer .newsletter-form');

        if (!footerNewsletterForms.length) {
            return;
        }

        footerNewsletterForms.forEach(form => {
            form.addEventListener('submit', async function (e) {
                e.preventDefault();

                const emailInput = this.querySelector('input[type="email"]');
                const email = emailInput && emailInput.value.trim();

                if (!email) {
                    return;
                }

                // Redirigir al formulario completo de newsletter en la página de contacto
                window.location.href = '/contact.html#newsletter-section';
            });
        });
    }

    function setupSmoothScroll() {
        document.querySelectorAll('a[href^="#"]').forEach(anchor => {
            anchor.addEventListener('click', function (e) {
                const href = this.getAttribute('href');

                if (href !== '#' && !this.classList.contains('toggle-details') && !this.classList.contains('open-modal')) {
                    e.preventDefault();

                    const targetElement = document.querySelector(href);

                    if (targetElement) {
                        window.scrollTo({
                            top: targetElement.offsetTop - 100,
                            behavior: 'smooth'
                        });
                    }
                }
            });
        });
    }

    function setupThemeToggle() {
        const body = document.body;
        const buttons = Array.from(document.querySelectorAll('.theme-toggle__button'));
        const themes = ['theme-default', 'theme-light', 'theme-dark'];

        const applyTheme = theme => {
            const validTheme = themes.includes(theme) ? theme : 'theme-default';
            themes.forEach(name => body.classList.remove(name));
            body.classList.add(validTheme);
            return validTheme;
        };

        const syncButtons = theme => {
            buttons.forEach(button => {
                const isActive = button.dataset.theme === theme;
                button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
                button.classList.toggle('is-active', isActive);
            });
        };

        let storedTheme = null;

        try {
            storedTheme = localStorage.getItem('pfy-theme');
        } catch (error) {
            storedTheme = null;
        }

        const activeTheme = applyTheme(storedTheme);
        syncButtons(activeTheme);

        if (!buttons.length) {
            return;
        }

        buttons.forEach(button => {
            button.addEventListener('click', () => {
                const selectedTheme = applyTheme(button.dataset.theme);
                syncButtons(selectedTheme);

                try {
                    localStorage.setItem('pfy-theme', selectedTheme);
                } catch (error) {}
            });
        });
    }

    function setupShareActions() {
        const shareContainers = Array.from(document.querySelectorAll('.share-actions'));

        if (!shareContainers.length) {
            return;
        }

        const getShareData = () => {
            const url = window.location.href;
            const title = (document.querySelector('.hero__title')?.textContent || document.title || '').trim();
            const subtitle = (document.querySelector('.hero__subtitle')?.textContent || '').trim();
            const text = subtitle || 'Comparte este capítulo de Entre Amores y Abismos.';

            return {
                url,
                title: title || 'Entre Amores y Abismos',
                text
            };
        };

        const setStatus = (container, message) => {
            const status = container.querySelector('.share-actions__status');

            if (!status) {
                return;
            }

            status.textContent = message;
        };

        const emitShareEvent = channel => {
            try {
                document.dispatchEvent(
                    new CustomEvent('pfy:share', {
                        detail: {
                            channel
                        }
                    })
                );
            } catch (error) {}
        };

        const openShareUrl = (type, data) => {
            const encodedUrl = encodeURIComponent(data.url);
            const encodedTitle = encodeURIComponent(data.title);
            const encodedText = encodeURIComponent(data.text);

            if (type === 'email') {
                window.location.href = `mailto:?subject=${encodedTitle}&body=${encodedText}%0A%0A${encodedUrl}`;
                return true;
            }

            const targets = {
                x: `https://twitter.com/intent/tweet?text=${encodedTitle}%20-%20${encodedUrl}`,
                facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`,
                instagram: `https://www.instagram.com/`,
                bluesky: `https://bsky.app/`
            };

            if (targets[type]) {
                const newWindow = window.open(targets[type], '_blank', 'noopener,noreferrer');

                if (newWindow) {
                    newWindow.opener = null;
                }

                return true;
            }

            return false;
        };

        const copyToClipboard = async (text, container) => {
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(text);
                    setStatus(container, 'Enlace copiado al portapapeles.');
                    emitShareEvent('copy');
                    return;
                }
            } catch (error) {
                // Continuar hacia el fallback
            }

            const tempInput = document.createElement('textarea');
            tempInput.value = text;
            tempInput.setAttribute('aria-hidden', 'true');
            tempInput.style.position = 'fixed';
            tempInput.style.opacity = '0';
            document.body.appendChild(tempInput);
            tempInput.select();
            document.execCommand('copy');
            document.body.removeChild(tempInput);
            setStatus(container, 'Enlace copiado al portapapeles.');
            emitShareEvent('copy');
        };

        shareContainers.forEach(container => {
            const buttons = Array.from(container.querySelectorAll('.share-actions__button'));

            if (!buttons.length) {
                return;
            }

            buttons.forEach(button => {
                button.addEventListener('click', event => {
                    event.preventDefault();

                    const type = button.dataset.share;
                    const shareData = getShareData();

                    if (!type) {
                        return;
                    }

                    if (type === 'copy') {
                        copyToClipboard(shareData.url, container);
                        return;
                    }

                    if (navigator.share) {
                        navigator
                            .share({
                                title: shareData.title,
                                text: shareData.text,
                                url: shareData.url
                            })
                            .then(() => {
                                setStatus(container, 'Compartido desde tu dispositivo.');
                                emitShareEvent(type);
                            })
                            .catch(() => {
                                const openedFallback = openShareUrl(type, shareData);
                                if (openedFallback) {
                                    emitShareEvent(type);
                                }
                            });

                        return;
                    }

                    const opened = openShareUrl(type, shareData);

                    if (opened) {
                        emitShareEvent(type);
                    }

                    if (!opened) {
                        setStatus(container, 'No se pudo abrir la opción de compartido.');
                    }
                });
            });
        });
    }

    function init() {
        setupMobileNavigation();
        setupNavigationSubmenus();
        setupAnimateOnScroll();
        setupFooterNewsletterForm();
        setupSmoothScroll();
        setupShareActions();
        setupThemeToggle();
    }

    document.addEventListener('DOMContentLoaded', init);

    window.Main = {
        init,
        setupMobileNavigation,
        setupAnimateOnScroll,
        setupFooterNewsletterForm,
        setupSmoothScroll,
        setupShareActions
    };
})(window, document);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', function() {
    var swUrl = '/sw.js';
    if (window.__trustedTypesPolicy) {
      swUrl = window.__trustedTypesPolicy.createScriptURL(swUrl);
    } else if (window.trustedTypes) {
      try {
        var p = window.trustedTypes.createPolicy('default', {
          createHTML: function(i){return i;},
          createScriptURL: function(i){return i;}
        });
        window.__trustedTypesPolicy = p;
        swUrl = p.createScriptURL(swUrl);
      } catch(e){}
    }
    navigator.serviceWorker
      .register(swUrl, { updateViaCache: 'none' })
      .catch(function(){});
  });
}
