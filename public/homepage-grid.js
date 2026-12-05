(function () {
  'use strict';

  const stage = document.querySelector('[data-hg-stage]');
  if (!stage) return;

  const views = new Map();
  stage.querySelectorAll('[data-hg-view]').forEach(el => {
    views.set(el.dataset.hgView, el);
  });

  const PARENT = {
    'learn': 'root',
    'install': 'root',
    'learn-why': 'learn',
    'learn-samples': 'learn',
    'learn-video': 'learn',
    'learn-try': 'learn',
    'learn-praise': 'learn',
    'sales': 'install',
  };

  let currentView = 'root';
  let setWhySlide = null;

  function pauseVideoIfPlaying() {
    const video = document.getElementById('intro-video');
    if (video && !video.paused) video.pause();
  }

  function showView(name, options) {
    options = options || {};
    if (!views.has(name)) name = 'root';
    if (currentView === 'learn-video' && name !== 'learn-video') {
      pauseVideoIfPlaying();
    }
    if (name === 'learn-why' && currentView !== 'learn-why' && setWhySlide) {
      setWhySlide(0);
    }
    views.forEach((el, key) => {
      const active = key === name;
      el.hidden = !active;
      el.classList.toggle('is-active', active);
    });
    currentView = name;

    if (options.pushHistory !== false) {
      const url = new URL(location.href);
      if (name === 'root') url.searchParams.delete('view');
      else url.searchParams.set('view', name);
      history.pushState({ view: name }, '', url.pathname + url.search + url.hash);
    }

    if (options.focus !== false) {
      const activeEl = views.get(name);
      const focusTarget = activeEl && (activeEl.querySelector('.hg-back') || activeEl.querySelector('.hg-square'));
      if (focusTarget && options.fromUser) {
        focusTarget.focus({ preventScroll: true });
      }
    }
  }

  stage.addEventListener('click', event => {
    const trigger = event.target.closest('[data-hg-goto]');
    if (!trigger) return;
    event.preventDefault();
    showView(trigger.dataset.hgGoto, { pushHistory: true, fromUser: true });
  });

  document.addEventListener('keydown', event => {
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (currentView === 'learn-why' && setWhySlide) {
      if (event.key === 'ArrowRight') { setWhySlide(whyIndex + 1); return; }
      if (event.key === 'ArrowLeft') { setWhySlide(whyIndex - 1); return; }
    }
    if (event.key !== 'Escape' || currentView === 'root') return;
    const parent = PARENT[currentView] || 'root';
    showView(parent, { pushHistory: true, fromUser: true });
  });

  // Interactive carousel for The why and how of SmallDocs
  let whyIndex = 0;
  const whyCarousel = document.querySelector('[data-why-carousel]');
  if (whyCarousel) {
    const slides = Array.from(whyCarousel.querySelectorAll('[data-why-slide]'));
    const dots = Array.from(whyCarousel.querySelectorAll('[data-why-dot]'));
    const counter = whyCarousel.querySelector('[data-why-counter]');
    const prevBtn = whyCarousel.querySelector('[data-why-prev]');
    const nextBtn = whyCarousel.querySelector('[data-why-next]');

    setWhySlide = function (next) {
      const clamped = Math.max(0, Math.min(slides.length - 1, next));
      whyIndex = clamped;
      slides.forEach((el, i) => {
        const active = i === clamped;
        el.hidden = !active;
        el.classList.toggle('is-active', active);
      });
      dots.forEach((dot, i) => {
        const active = i === clamped;
        dot.classList.toggle('is-active', active);
        dot.setAttribute('aria-selected', String(active));
      });
      if (counter) counter.textContent = (clamped + 1) + ' of ' + slides.length;
      if (prevBtn) prevBtn.disabled = clamped === 0;
      if (nextBtn) {
        const isLast = clamped === slides.length - 1;
        nextBtn.textContent = isLast ? 'Install Now \u2192' : 'Next \u2192';
        nextBtn.classList.toggle('is-cta', isLast);
      }
    };

    if (prevBtn) prevBtn.addEventListener('click', () => setWhySlide(whyIndex - 1));
    if (nextBtn) {
      nextBtn.addEventListener('click', () => {
        if (whyIndex === slides.length - 1) {
          showView('install', { pushHistory: true, fromUser: true });
        } else {
          setWhySlide(whyIndex + 1);
        }
      });
    }
    dots.forEach((dot, i) => dot.addEventListener('click', () => setWhySlide(i)));

    let swipeStartX = null;
    whyCarousel.addEventListener('touchstart', e => {
      if (e.touches && e.touches.length === 1) swipeStartX = e.touches[0].clientX;
    }, { passive: true });
    whyCarousel.addEventListener('touchend', e => {
      if (swipeStartX === null || !e.changedTouches || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - swipeStartX;
      swipeStartX = null;
      if (Math.abs(dx) >= 48) {
        setWhySlide(dx < 0 ? whyIndex + 1 : whyIndex - 1);
      }
    }, { passive: true });

    setWhySlide(0);
  }

  window.addEventListener('popstate', event => {
    const fromState = event.state && event.state.view;
    const fromQuery = new URLSearchParams(location.search).get('view');
    showView(fromState || fromQuery || 'root', { pushHistory: false, fromUser: false });
  });

  // Restore initial view from ?view=..., referral/install query, or section hash
  const params = new URLSearchParams(location.search);
  const initialParam = params.get('view');
  const hashViewMap = {
    '#install': 'install',
    '#start': 'install',
    '#why': 'learn-why',
    '#learn': 'learn-samples',
    '#try': 'learn-try',
    '#praise': 'learn-praise',
    '#talk-to-sales': 'sales',
    '#teams': 'sales',
  };
  const initial = (initialParam && views.has(initialParam))
    ? initialParam
    : (params.has('ref') || params.get('install') === 'google')
      ? 'install'
      : hashViewMap[location.hash];
  if (initial && views.has(initial)) {
    showView(initial, { pushHistory: false, fromUser: false });
  }

  // Referral code forwarding & signup handlers (matching homepage-next.js)
  const referralCode = new URLSearchParams(location.search).get('ref');
  if (referralCode && /^[A-Za-z0-9_-]{24}$/.test(referralCode)) {
    document.querySelectorAll('.homepage-google').forEach(link => {
      const target = new URL(link.href);
      target.searchParams.set('ref', referralCode);
      link.href = target.href;
    });
  }

  document.querySelectorAll('.homepage-google').forEach(link => link.addEventListener('click', event => {
    if (document.body.dataset.googleEnabled === 'true') return;
    event.preventDefault();
    const status = link.parentElement && link.parentElement.querySelector('.start-status');
    if (status) status.textContent = 'Google sign-in is unavailable right now. Use email to continue.';
  }));

  document.querySelectorAll('[data-install-form]').forEach(form => form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const button = form.querySelector('button');
    const status = form.parentElement.querySelector('.start-status');
    const email = form.elements.email.value.trim();
    button.disabled = true;
    status.textContent = 'Sending code...';
    try {
      const response = await fetch('/api/cloud/auth/email/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, return_to: '/cloud/profile', referral_code: referralCode }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error();
      location.assign('/cloud/sign-in?return=%2Fcloud%2Fprofile&email=' + encodeURIComponent(email) + '&challenge=' + encodeURIComponent(data.challenge_id)
        + (referralCode ? '&ref=' + encodeURIComponent(referralCode) : ''));
    } catch (_) {
      status.textContent = document.body.dataset.googleEnabled === 'true'
        ? 'The code could not be sent. Try again, or continue with Google.'
        : 'The code could not be sent. Try again.';
      button.disabled = false;
    }
  }));

  // Hydrate Install Directly and Try Without Installing blocks
  document.querySelectorAll('[data-home-install]').forEach(card => {
    card.outerHTML = window.SDocCliSetup.cloudInstallMarkup({
      origin: location.origin,
      windows: window.SDocCliSetup.isWindows(),
      referralCode: document.body.dataset.referralCode,
    });
  });
  document.querySelectorAll('[data-home-install]').forEach(window.SDocCliSetup.bindInstallCopy);

  document.querySelectorAll('[data-home-mcp]').forEach(card => {
    card.outerHTML = window.SDocCliSetup.cloudMcpMarkup({
      origin: location.origin,
      windows: window.SDocCliSetup.isWindows(),
    });
  });
  document.querySelectorAll('[data-home-mcp]').forEach(window.SDocCliSetup.bindInstallCopy);

  document.querySelectorAll('[data-home-try]').forEach(slot => {
    slot.outerHTML = window.SDocCliSetup.tryWithoutInstallMarkup({
      origin: location.origin,
      windows: window.SDocCliSetup.isWindows(),
    });
  });
  document.querySelectorAll('[data-home-try]').forEach(box => {
    window.SDocCliSetup.bindInstallCopy(box, () => {
      fetch('/api/try/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'prompt_copy' }),
        keepalive: true,
      }).catch(() => {});
    });
  });

  // Teams / Talk to Sales CRM form
  const form = document.getElementById('teamsForm');
  if (form) {
    const email = document.getElementById('tf-email');
    const name = document.getElementById('tf-name');
    const message = document.getElementById('tf-message');
    const hp = document.getElementById('tf-website');
    const submit = document.getElementById('tf-submit');
    const status = document.getElementById('tf-status');

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const contactName = name.value.trim();
      if (!contactName) {
        status.textContent = 'Enter your name.';
        status.classList.add('err');
        name.focus();
        return;
      }
      const address = email.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address)) {
        status.textContent = 'Enter a valid email address.';
        status.classList.add('err');
        email.focus();
        return;
      }
      status.classList.remove('err');
      status.textContent = 'Sending...';
      submit.disabled = true;
      try {
        const response = await fetch('/api/teams-interest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: address,
            name: contactName,
            message: message.value.trim(),
            website: hp.value,
          }),
        });
        if (!response.ok) throw new Error('http ' + response.status);
        form.innerHTML = '<div class="teams-thanks">Thanks. We will be in touch at <strong>'
          + address.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</strong>.</div>';
      } catch (_) {
        submit.disabled = false;
        status.classList.add('err');
        status.textContent = 'Something went wrong; nothing was sent. Try again, or email hi@smalldocs.org.';
      }
    });
  }
})();

/* Flat-base rolling physics for the two proof bubbles on the left third.
   Both bubbles rest evenly on the same horizontal baseline and stay still at
   rest. Moving the pointer across them (or dragging/flicking) rolls them along
   the floor with coupled rotation (dTheta = dx / r) and elastic ball-to-ball
   collisions, while a gentle gravitational well pulls them back to their home
   positions so they roll smoothly upright to their starting angles. */
(function () {
  'use strict';

  const container = document.querySelector('.hg-stickers');
  if (!container) return;
  const installsEl = container.querySelector('.hg-sticker-installs');
  const githubEl = container.querySelector('.hg-sticker-github');
  if (!installsEl || !githubEl) return;

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const FLOOR_PAD = 6;
  const RESTITUTION = 0.68;
  const WALL_BOUNCE = 0.52;
  const SPRING_K = 6.5;       // gentle gravitational pull back to resting spot
  const DAMPING = 2.6;        // smooth viscous damping so oscillations settle cleanly
  const MAX_SPEED = 620;

  let width = 320;
  let floorY = 200;
  let minDist = 150;
  let rafId = 0;
  let lastTime = 0;
  let lastPointer = null;
  let drag = null;

  const balls = [
    { el: installsEl, r: 96, mass: 1, homeX: 96, x: 96, vx: 0, homeDeg: 6, deg: 6, dragged: false },
    { el: githubEl,   r: 58, mass: 1, homeX: 248, x: 248, vx: 0, homeDeg: -8, deg: -8, dragged: false },
  ];

  function measure(resetPositions) {
    const rect = container.getBoundingClientRect();
    width = Math.max(240, rect.width);
    balls[0].r = installsEl.offsetWidth / 2 || 96;
    balls[1].r = githubEl.offsetWidth / 2 || 58;
    balls[0].mass = balls[0].r * balls[0].r;
    balls[1].mass = balls[1].r * balls[1].r;
    floorY = Math.max(balls[0].r * 2, balls[1].r * 2) + FLOOR_PAD;

    // Exact tangent distance for two circles resting on the same flat baseline:
    // sqrt((r1 + r2)^2 - (r1 - r2)^2) = 2 * sqrt(r1 * r2)
    minDist = 2 * Math.sqrt(balls[0].r * balls[1].r) + 2;

    const clusterW = balls[0].r + minDist + balls[1].r;
    const startLeft = Math.max(2, Math.min(8, (width - clusterW) * 0.25));
    balls[0].homeX = startLeft + balls[0].r;
    balls[1].homeX = Math.min(width - balls[1].r - 2, balls[0].homeX + minDist);
    // Keep exact non-overlapping baseline fit on very narrow widths
    if (balls[1].homeX - balls[0].homeX < minDist) {
      balls[0].homeX = Math.max(balls[0].r, balls[1].homeX - minDist);
    }

    if (resetPositions) {
      balls.forEach(b => {
        b.x = b.homeX;
        b.vx = 0;
        b.deg = b.homeDeg;
      });
    } else {
      balls.forEach(b => {
        b.x = Math.min(width - b.r, Math.max(b.r, b.x));
        b.deg = b.homeDeg + ((b.x - b.homeX) / b.r) * (180 / Math.PI);
      });
    }
    render();
  }

  function render() {
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      const tx = b.x - b.r;
      const ty = floorY - b.r * 2;
      b.el.style.transform = 'translate3d(' + tx.toFixed(2) + 'px, ' + ty.toFixed(2) + 'px, 0) rotate(' + b.deg.toFixed(2) + 'deg)';
    }
  }

  function startLoop() {
    if (rafId || reducedMotion.matches) return;
    lastTime = performance.now();
    rafId = requestAnimationFrame(step);
  }

  function step(now) {
    rafId = 0;
    const dt = Math.min(0.032, Math.max(0.004, (now - lastTime) / 1000));
    lastTime = now;

    // 1. Gravitational restoring force toward resting position + damping
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      if (b.dragged) continue;
      const disp = b.x - b.homeX;
      const acc = -SPRING_K * disp - DAMPING * b.vx;
      b.vx += acc * dt;
      b.x += b.vx * dt;

      // Soft stage walls
      const minX = b.r;
      const maxX = Math.max(minX, width - b.r);
      if (b.x < minX) {
        b.x = minX;
        if (b.vx < 0) b.vx = -b.vx * WALL_BOUNCE;
      } else if (b.x > maxX) {
        b.x = maxX;
        if (b.vx > 0) b.vx = -b.vx * WALL_BOUNCE;
      }
    }

    // 2. Elastic collision between the two balls resting on the flat floor
    const a = balls[0];
    const b = balls[1];
    const dx = b.x - a.x;
    if (dx < minDist) {
      const overlap = minDist - dx;
      const invA = a.dragged ? 0 : 1 / a.mass;
      const invB = b.dragged ? 0 : 1 / b.mass;
      const invSum = invA + invB;
      if (invSum > 0) {
        a.x -= overlap * (invA / invSum);
        b.x += overlap * (invB / invSum);
        const relV = b.vx - a.vx;
        if (relV < 0) {
          const j = -(1 + RESTITUTION) * relV / invSum;
          a.vx -= j * invA;
          b.vx += j * invB;
        }
      }
      // Re-clamp to stage bounds after separation
      a.x = Math.min(Math.max(a.r, width - a.r), Math.max(a.r, a.x));
      b.x = Math.min(Math.max(b.r, width - b.r), Math.max(b.r, b.x));
    }

    // 3. Coupled rolling without slipping: rolling back to homeX automatically
    // unwinds rotation right back to homeDeg so text always settles upright.
    let settled = !drag;
    for (let i = 0; i < balls.length; i++) {
      const ball = balls[i];
      ball.deg = ball.homeDeg + ((ball.x - ball.homeX) / ball.r) * (180 / Math.PI);
      if (Math.abs(ball.vx) > 0.6 || Math.abs(ball.x - ball.homeX) > 0.35) {
        settled = false;
      }
    }

    if (settled) {
      balls.forEach(ball => {
        ball.x = ball.homeX;
        ball.vx = 0;
        ball.deg = ball.homeDeg;
      });
      render();
      return;
    }

    render();
    rafId = requestAnimationFrame(step);
  }

  // Hover sweep nudge: brushing the mouse across a bubble rolls it gently
  // in the pointer's direction; slow hovers barely budge it so GitHub stays easy to click.
  container.addEventListener('pointermove', event => {
    if (reducedMotion.matches || drag || event.pointerType === 'touch') return;
    const now = performance.now();
    const rect = container.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;

    if (lastPointer) {
      const dt = Math.max(0.008, (now - lastPointer.t) / 1000);
      const pvX = Math.max(-900, Math.min(900, (px - lastPointer.x) / dt));
      if (Math.abs(pvX) > 45) {
        for (let i = 0; i < balls.length; i++) {
          const ball = balls[i];
          if (event.target && event.target.closest && event.target.closest('a') && ball.el.contains(event.target)) continue;
          const cy = floorY - ball.r;
          const dist = Math.hypot(px - ball.x, py - cy);
          if (dist <= ball.r + 6) {
            const impulse = Math.max(-220, Math.min(220, pvX * 0.24));
            ball.vx = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, ball.vx + impulse * 0.45));
            startLoop();
          }
        }
      }
    }
    lastPointer = { x: px, y: py, t: now };
  });

  container.addEventListener('pointerleave', () => {
    lastPointer = null;
  });

  // Pointer drag + flick along the flat floor (clicks < 6px still follow links)
  balls.forEach(ball => {
    let suppressClick = false;
    ball.el.addEventListener('click', event => {
      if (suppressClick) {
        event.preventDefault();
        event.stopPropagation();
        suppressClick = false;
      }
    }, true);

    ball.el.addEventListener('pointerdown', event => {
      if (event.button !== 0 || reducedMotion.matches) return;
      if (event.target && event.target.closest && event.target.closest('a')) return;
      const rect = container.getBoundingClientRect();
      const px = event.clientX - rect.left;
      suppressClick = false;
      ball.dragged = true;
      ball.vx = 0;
      ball.el.classList.add('is-dragging');
      drag = {
        ball,
        pointerId: event.pointerId,
        startX: event.clientX,
        offsetX: ball.x - px,
        lastX: ball.x,
        lastT: performance.now(),
        moved: false,
        markMoved() { suppressClick = true; },
      };
      startLoop();
    });
  });

  window.addEventListener('pointermove', event => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const ball = drag.ball;
    if (!drag.moved && Math.abs(event.clientX - drag.startX) >= 6) {
      drag.moved = true;
      drag.markMoved();
    }
    const rect = container.getBoundingClientRect();
    const now = performance.now();
    const dt = Math.max(0.008, (now - drag.lastT) / 1000);
    const nextX = Math.min(Math.max(ball.r, width - ball.r), Math.max(ball.r, event.clientX - rect.left + drag.offsetX));
    const ivx = (nextX - drag.lastX) / dt;
    ball.vx = ball.vx * 0.4 + Math.max(-MAX_SPEED, Math.min(MAX_SPEED, ivx)) * 0.6;
    ball.x = nextX;
    drag.lastX = nextX;
    drag.lastT = now;
    startLoop();
  });

  function releaseDrag(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const ball = drag.ball;
    ball.dragged = false;
    ball.el.classList.remove('is-dragging');
    if (!drag.moved) ball.vx = 0;
    drag = null;
    startLoop();
  }
  window.addEventListener('pointerup', releaseDrag);
  window.addEventListener('pointercancel', releaseDrag);

  measure(true);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => measure(true));
  }
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => measure(false), 80);
  }, { passive: true });
})();

