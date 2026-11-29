/**
 * Iris ring — a living version of the app icon.
 * Several translucent silk ribbons twist around a circle. Loudness (0..1) makes them
 * swell, ripple and flow faster; silence lets them settle into a calm, thin ring.
 * Pure canvas 2D, no dependencies. Works in the renderer and in a plain browser.
 */
(function (root) {
    const TAU = Math.PI * 2;

    // Each ribbon: lobes (k), twist rate (m), base width, flow speed, phase, opacity
    const RIBBONS = [
        { k: 3, k2: 5, m: 1.5, w: 0.060, sp: 0.55, p: 0.0, a: 0.10 },
        { k: 2, k2: 4, m: 1.0, w: 0.050, sp: -0.42, p: 1.7, a: 0.09 },
        { k: 4, k2: 3, m: 2.0, w: 0.040, sp: 0.70, p: 3.1, a: 0.08 },
        { k: 3, k2: 2, m: 1.0, w: 0.070, sp: -0.33, p: 4.4, a: 0.07 },
        { k: 5, k2: 3, m: 2.5, w: 0.030, sp: 0.85, p: 2.2, a: 0.10 },
        { k: 2, k2: 5, m: 1.5, w: 0.055, sp: 0.48, p: 5.3, a: 0.08 },
        { k: 4, k2: 6, m: 0.5, w: 0.045, sp: -0.60, p: 0.9, a: 0.09 }
    ];
    const STEPS = 220;

    /**
     * @param ctx   CanvasRenderingContext2D (already scaled for devicePixelRatio)
     * @param size  drawing size in CSS px (square)
     * @param t     seconds
     * @param level 0..1 loudness (already smoothed)
     */
    function draw(ctx, size, t, level) {
        const c = size / 2;
        const lv = Math.max(0, Math.min(1, level));
        const R = size * 0.30 * (0.9 + lv * 0.22);
        const ripple = 0.02 + lv * 0.10;          // how wavy the ribbons get
        const spread = 0.75 + lv * 0.9;            // how fat the ribbons get
        const flow = t;                            // caller controls speed (see renderer)

        ctx.clearRect(0, 0, size, size);
        ctx.save();
        ctx.translate(c, c);
        ctx.rotate(t * 0.06);
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineJoin = 'round';

        for (const rb of RIBBONS) {
            const outer = [];
            const inner = [];
            for (let i = 0; i <= STEPS; i++) {
                const th = (i / STEPS) * TAU;
                const wob = ripple * Math.sin(rb.k * th + rb.p + flow * rb.sp)
                          + ripple * 0.45 * Math.sin(rb.k2 * th - rb.p - flow * rb.sp * 0.7);
                const r = R * (1 + wob);
                // |sin| makes the ribbon pinch to a twist and open again
                const twist = Math.abs(Math.sin(rb.m * th + rb.p * 0.5 + flow * 0.35 * Math.sign(rb.sp)));
                const hw = size * rb.w * spread * (0.12 + 0.88 * twist) * 0.5;
                const cos = Math.cos(th), sin = Math.sin(th);
                outer.push([(r + hw) * cos, (r + hw) * sin]);
                inner.push([(r - hw) * cos, (r - hw) * sin]);
            }

            // silky body
            const g = ctx.createRadialGradient(0, 0, R * 0.7, 0, 0, R * 1.35);
            g.addColorStop(0, `rgba(255,255,255,${rb.a * 0.6})`);
            g.addColorStop(0.5, `rgba(255,255,255,${rb.a * (1 + lv * 0.8)})`);
            g.addColorStop(1, `rgba(255,255,255,${rb.a * 0.4})`);
            ctx.beginPath();
            ctx.moveTo(outer[0][0], outer[0][1]);
            for (let i = 1; i < outer.length; i++) ctx.lineTo(outer[i][0], outer[i][1]);
            for (let i = inner.length - 1; i >= 0; i--) ctx.lineTo(inner[i][0], inner[i][1]);
            ctx.closePath();
            ctx.fillStyle = g;
            ctx.fill('evenodd');

            // bright silk edges
            ctx.lineWidth = Math.max(0.6, size * 0.0028);
            ctx.strokeStyle = `rgba(255,255,255,${0.18 + lv * 0.22})`;
            ctx.beginPath();
            ctx.moveTo(outer[0][0], outer[0][1]);
            for (let i = 1; i < outer.length; i++) ctx.lineTo(outer[i][0], outer[i][1]);
            ctx.stroke();
            ctx.strokeStyle = `rgba(255,255,255,${0.08 + lv * 0.12})`;
            ctx.beginPath();
            ctx.moveTo(inner[0][0], inner[0][1]);
            for (let i = 1; i < inner.length; i++) ctx.lineTo(inner[i][0], inner[i][1]);
            ctx.stroke();
        }
        ctx.restore();
    }

    /** Size a canvas for the screen's pixel ratio; returns the 2D context */
    function setup(canvas, size) {
        const dpr = (root.devicePixelRatio || 1);
        canvas.width = Math.round(size * dpr);
        canvas.height = Math.round(size * dpr);
        canvas.style.width = `${size}px`;
        canvas.style.height = `${size}px`;
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return ctx;
    }

    const api = { draw, setup };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.IrisRing = api;
})(typeof window !== 'undefined' ? window : globalThis);
