(function () {
  'use strict';

  // Built-in demo apps. They run on the sender canvas, so they exercise the same
  // WebRTC video + input data channel as real UptoPlay apps, with no external site.

  const COLORS = ['#f472b6', '#a78bfa', '#38bdf8', '#34d399', '#fbbf24', '#fb7185', '#22d3ee'];

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  // ---------------- Neon Pong ----------------
  function createPong(opts) {
    const ctx = opts.ctx;
    const onFrame = opts.onFrame;
    const W = opts.W;
    const H = opts.H;

    const PW = 14;
    const PH = 92;
    const MARGIN = 26;
    const R = 9;

    const s = {
      leftY: H / 2,
      rightY: H / 2,
      ball: { x: W / 2, y: H / 2, vx: 0, vy: 0, speed: 420 },
      scoreL: 0,
      scoreR: 0,
      keys: new Set(),
      pointerY: null,
      serveIn: 1.2,
      serveDir: Math.random() < 0.5 ? -1 : 1,
      last: 0,
      raf: 0,
      running: false,
    };

    function serve() {
      const angle = (Math.random() - 0.5) * 0.7;
      s.ball.x = W / 2;
      s.ball.y = H / 2;
      s.ball.speed = 420;
      s.ball.vx = Math.cos(angle) * s.ball.speed * s.serveDir;
      s.ball.vy = Math.sin(angle) * s.ball.speed;
    }

    function update(dt) {
      // Left paddle: pointer with priority, then keys.
      let dir = 0;
      if (s.keys.has('ArrowUp') || s.keys.has('KeyW')) dir -= 1;
      if (s.keys.has('ArrowDown') || s.keys.has('KeyS')) dir += 1;
      if (dir !== 0) {
        s.leftY += dir * 560 * dt;
        s.pointerY = null;
      } else if (s.pointerY != null) {
        s.leftY += clamp(s.pointerY - s.leftY, -760 * dt, 760 * dt);
      }
      s.leftY = clamp(s.leftY, PH / 2 + 10, H - PH / 2 - 10);

      // Right paddle: simple AI.
      const aiTarget = clamp(s.ball.y, PH / 2 + 10, H - PH / 2 - 10);
      s.rightY += clamp(aiTarget - s.rightY, -330 * dt, 330 * dt);
      s.rightY = clamp(s.rightY, PH / 2 + 10, H - PH / 2 - 10);

      if (s.serveIn > 0) {
        s.serveIn -= dt;
        if (s.serveIn <= 0) serve();
        return;
      }

      const b = s.ball;
      b.x += b.vx * dt;
      b.y += b.vy * dt;

      if (b.y - R < 0) {
        b.y = R;
        b.vy = Math.abs(b.vy);
      } else if (b.y + R > H) {
        b.y = H - R;
        b.vy = -Math.abs(b.vy);
      }

      // Left paddle bounce.
      if (b.vx < 0 && b.x - R <= MARGIN + PW && b.x + R >= MARGIN && Math.abs(b.y - s.leftY) <= PH / 2 + R) {
        b.x = MARGIN + PW + R;
        b.speed = Math.min(920, b.speed * 1.045);
        b.vx = Math.abs(Math.cos(Math.atan2(b.vy, Math.abs(b.vx)))) * b.speed;
        b.vy = b.vy + (b.y - s.leftY) * 3.4;
      }
      // Right paddle bounce.
      if (b.vx > 0 && b.x + R >= W - MARGIN - PW && b.x - R <= W - MARGIN && Math.abs(b.y - s.rightY) <= PH / 2 + R) {
        b.x = W - MARGIN - PW - R;
        b.speed = Math.min(920, b.speed * 1.045);
        b.vx = -Math.abs(Math.cos(Math.atan2(b.vy, Math.abs(b.vx)))) * b.speed;
        b.vy = b.vy + (b.y - s.rightY) * 3.4;
      }
      // Cap vertical speed and re-normalize to the current speed.
      b.vy = clamp(b.vy, -0.85 * b.speed, 0.85 * b.speed);
      const mag = Math.hypot(b.vx, b.vy) || 1;
      b.vx = (b.vx / mag) * b.speed;
      b.vy = (b.vy / mag) * b.speed;

      if (b.x < -40) {
        s.scoreR += 1;
        s.serveDir = 1;
        s.serveIn = 0.9;
        s.ball.x = W / 2;
        s.ball.y = H / 2;
        s.ball.vx = 0;
        s.ball.vy = 0;
      } else if (b.x > W + 40) {
        s.scoreL += 1;
        s.serveDir = -1;
        s.serveIn = 0.9;
        s.ball.x = W / 2;
        s.ball.y = H / 2;
        s.ball.vx = 0;
        s.ball.vy = 0;
      }
    }

    function draw() {
      const bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#050913');
      bg.addColorStop(1, '#0c1830');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      // Center line.
      ctx.save();
      ctx.strokeStyle = 'rgba(148, 197, 255, 0.22)';
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 14]);
      ctx.beginPath();
      ctx.moveTo(W / 2, 16);
      ctx.lineTo(W / 2, H - 16);
      ctx.stroke();
      ctx.restore();

      // Scores.
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(226, 232, 240, 0.16)';
      ctx.font = '700 84px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText(String(s.scoreL), W / 2 - 110, 110);
      ctx.fillText(String(s.scoreR), W / 2 + 110, 110);

      // Paddles.
      ctx.save();
      ctx.shadowColor = '#38bdf8';
      ctx.shadowBlur = 22;
      ctx.fillStyle = '#5eead4';
      roundRect(ctx, MARGIN, s.leftY - PH / 2, PW, PH, 7);
      ctx.fill();
      ctx.shadowColor = '#f472b6';
      ctx.fillStyle = '#f472b6';
      roundRect(ctx, W - MARGIN - PW, s.rightY - PH / 2, PW, PH, 7);
      ctx.fill();
      ctx.restore();

      // Ball.
      if (s.serveIn <= 0) {
        ctx.save();
        ctx.shadowColor = '#fde047';
        ctx.shadowBlur = 24;
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(s.ball.x, s.ball.y, R, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
      ctx.font = '13px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText('Move the pointer or use W/S (Arrow keys) on the left paddle', 18, H - 16);
      ctx.textAlign = 'right';
      ctx.fillText('Neon Pong · demo app', W - 18, H - 16);
    }

    function loop(ts) {
      if (!s.running) return;
      if (!s.last) s.last = ts;
      if (ts - s.last >= 26) {
        const dt = Math.min(0.05, (ts - s.last) / 1000);
        s.last = ts;
        update(dt);
        draw();
        onFrame();
      }
      s.raf = requestAnimationFrame(loop);
    }

    return {
      start: function () {
        if (s.running) return;
        s.running = true;
        s.last = 0;
        s.raf = requestAnimationFrame(loop);
      },
      stop: function () {
        s.running = false;
        cancelAnimationFrame(s.raf);
      },
      input: function (ev) {
        if (!ev) return;
        if (ev.t === 'p' || ev.t === 'd' || ev.t === 'u') {
          const n = Number(ev.y);
          if (Number.isFinite(n)) s.pointerY = clamp(n, 0, 1) * H;
        } else if (ev.t === 'k' && ev.code) {
          if (ev.down) s.keys.add(ev.code);
          else s.keys.delete(ev.code);
        }
      },
    };
  }

  // ---------------- Bubble Pop ----------------
  function createBubbles(opts) {
    const ctx = opts.ctx;
    const onFrame = opts.onFrame;
    const W = opts.W;
    const H = opts.H;

    const s = {
      bubbles: [],
      sparks: [],
      score: 0,
      combo: 0,
      comboTimer: 0,
      spawnIn: 0.4,
      last: 0,
      raf: 0,
      running: false,
    };

    function spawn() {
      const r = 22 + Math.random() * 30;
      s.bubbles.push({
        x: r + 12 + Math.random() * (W - 2 * r - 24),
        y: H + r,
        r: r,
        vy: 42 + Math.random() * 70 + s.score * 0.35,
        drift: (Math.random() - 0.5) * 34,
        phase: Math.random() * Math.PI * 2,
        color: COLORS[Math.floor(Math.random() * COLORS.length)],
      });
      if (s.bubbles.length > 26) s.bubbles.shift();
    }

    function popAt(px, py) {
      for (let i = s.bubbles.length - 1; i >= 0; i -= 1) {
        const b = s.bubbles[i];
        if (Math.hypot(px - b.x, py - b.y) <= b.r + 4) {
          s.bubbles.splice(i, 1);
          s.combo = s.comboTimer > 0 ? s.combo + 1 : 1;
          s.comboTimer = 1.4;
          const gain = Math.max(1, Math.round(b.r / 10)) * Math.min(5, s.combo);
          s.score += gain;
          for (let k = 0; k < 14; k += 1) {
            const ang = Math.random() * Math.PI * 2;
            const sp = 60 + Math.random() * 240;
            s.sparks.push({
              x: b.x,
              y: b.y,
              vx: Math.cos(ang) * sp,
              vy: Math.sin(ang) * sp,
              life: 0.55,
              color: b.color,
              r: 2 + Math.random() * 3,
            });
          }
          return true;
        }
      }
      return false;
    }

    function update(dt) {
      s.spawnIn -= dt;
      if (s.spawnIn <= 0) {
        spawn();
        s.spawnIn = Math.max(0.2, 0.62 - s.score * 0.004);
      }
      s.comboTimer = Math.max(0, s.comboTimer - dt);
      if (s.comboTimer === 0) s.combo = 0;

      for (let i = s.bubbles.length - 1; i >= 0; i -= 1) {
        const b = s.bubbles[i];
        b.y -= b.vy * dt;
        b.x += Math.sin((b.y * 0.012) + b.phase) * b.drift * dt;
        b.x = clamp(b.x, b.r, W - b.r);
        if (b.y < -b.r - 10) s.bubbles.splice(i, 1);
      }
      for (let i = s.sparks.length - 1; i >= 0; i -= 1) {
        const p = s.sparks[i];
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 320 * dt;
        if (p.life <= 0) s.sparks.splice(i, 1);
      }
    }

    function draw() {
      const bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#160a2b');
      bg.addColorStop(1, '#2a1040');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      // Bubbles.
      for (const b of s.bubbles) {
        const g = ctx.createRadialGradient(b.x - b.r * 0.35, b.y - b.r * 0.35, b.r * 0.15, b.x, b.y, b.r);
        g.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
        g.addColorStop(0.22, b.color);
        g.addColorStop(1, 'rgba(15, 8, 30, 0.9)');
        ctx.save();
        ctx.globalAlpha = 0.92;
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.5;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.font = '600 ' + Math.round(b.r * 0.62) + 'px ui-sans-serif, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(Math.max(1, Math.round(b.r / 10))), b.x, b.y + 1);
      }
      ctx.textBaseline = 'alphabetic';

      // Sparks.
      for (const p of s.sparks) {
        ctx.globalAlpha = Math.max(0, p.life / 0.55);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // HUD.
      ctx.textAlign = 'left';
      ctx.fillStyle = '#f5f3ff';
      ctx.font = '700 34px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText('Score ' + s.score, 24, 52);
      if (s.combo > 1) {
        ctx.fillStyle = '#fbbf24';
        ctx.font = '600 20px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText('Combo x' + s.combo, 24, 82);
      }
      ctx.fillStyle = 'rgba(196, 181, 253, 0.75)';
      ctx.font = '13px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText('Click or tap bubbles to pop them', 24, H - 18);
      ctx.textAlign = 'right';
      ctx.fillText('Bubble Pop · demo app', W - 20, H - 18);
    }

    function loop(ts) {
      if (!s.running) return;
      if (!s.last) s.last = ts;
      if (ts - s.last >= 30) {
        const dt = Math.min(0.05, (ts - s.last) / 1000);
        s.last = ts;
        update(dt);
        draw();
        onFrame();
      }
      s.raf = requestAnimationFrame(loop);
    }

    return {
      start: function () {
        if (s.running) return;
        s.running = true;
        s.last = 0;
        for (let i = 0; i < 5; i += 1) spawn();
        s.raf = requestAnimationFrame(loop);
      },
      stop: function () {
        s.running = false;
        cancelAnimationFrame(s.raf);
      },
      input: function (ev) {
        if (!ev) return;
        if (ev.t === 'd' || ev.t === 'p') {
          if (ev.t === 'd') popAt(clamp(Number(ev.x) || 0, 0, 1) * W, clamp(Number(ev.y) || 0, 0, 1) * H);
        }
      },
    };
  }

  window.UptoPlayDemos = {
    create: function (kind, opts) {
      if (kind === 'bubbles') return createBubbles(opts);
      return createPong(opts);
    },
  };
})();
