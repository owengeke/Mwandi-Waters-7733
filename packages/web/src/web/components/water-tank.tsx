import { useEffect, useId, useRef, useState } from "react";
import { Check } from "lucide-react";
import { cn } from "../lib/utils";

/**
 * Decorative water-tank scene: a glass cylinder on a steel tower feeding a tap.
 * Purely illustrative — no client names, addresses or live data, so it is safe
 * to render anywhere on the public site.
 *
 * The loops are CSS animations (transform/opacity only). They pause while the
 * tank is scrolled out of view or the tab is hidden, so nothing animates where
 * nobody can see it. Reduced motion switches every loop off in styles.css.
 */
export function WaterTank({ className }: { className?: string }) {
  // Namespace the SVG ids so the component can appear more than once per page.
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const clip = `tank-clip-${uid}`;
  const water = `tank-water-${uid}`;
  const shade = `tank-shade-${uid}`;
  const ground = `tank-ground-${uid}`;

  const rootRef = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    let offscreen = false;
    let hidden = document.hidden;
    const sync = () => setPaused(offscreen || hidden);

    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              offscreen = !entries.some((entry) => entry.isIntersecting);
              sync();
            },
            { threshold: 0.05 },
          );
    observer?.observe(el);

    const onVisibility = () => {
      hidden = document.hidden;
      sync();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <div ref={rootRef} className={cn("relative mx-auto w-full max-w-md", paused && "tank-paused", className)}>
      <div className="rounded-3xl border border-line bg-soft p-6">
        <div aria-hidden="true">
          <svg viewBox="0 0 400 440" className="tank-sway block h-auto w-full">
            <defs>
              <clipPath id={clip}>
                <path d="M110 70 A90 22 0 0 1 290 70 L290 270 A90 22 0 0 1 110 270 Z" />
              </clipPath>
              <linearGradient id={water} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#67E8F9" />
                <stop offset="1" stopColor="var(--brand)" />
              </linearGradient>
              <linearGradient id={shade} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#021432" stopOpacity=".5" />
                <stop offset=".3" stopColor="#021432" stopOpacity="0" />
                <stop offset=".7" stopColor="#021432" stopOpacity="0" />
                <stop offset="1" stopColor="#021432" stopOpacity=".4" />
              </linearGradient>
              <radialGradient id={ground}>
                <stop offset="0" stopColor="#0F172A" stopOpacity=".25" />
                <stop offset="1" stopColor="#0F172A" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* Ground shadow */}
            <ellipse cx="200" cy="410" rx="160" ry="20" fill={`url(#${ground})`} />

            {/* Steel tower */}
            <g strokeLinecap="round">
              <line x1="150" y1="288" x2="143" y2="385" stroke="#1B3B63" strokeWidth="8" />
              <line x1="250" y1="288" x2="257" y2="385" stroke="#1B3B63" strokeWidth="8" />
              <line x1="125" y1="284" x2="105" y2="398" stroke="#2F6DA8" strokeWidth="10" />
              <line x1="275" y1="284" x2="295" y2="398" stroke="#2F6DA8" strokeWidth="10" />
              <line x1="115" y1="345" x2="285" y2="392" stroke="#4A90D0" strokeWidth="3" />
              <line x1="285" y1="345" x2="115" y2="392" stroke="#4A90D0" strokeWidth="3" />
            </g>

            {/* Glass cylinder */}
            <path d="M110 70 A90 22 0 0 1 290 70 L290 270 A90 22 0 0 1 110 270 Z" fill="rgba(125,196,234,.16)" />

            <g clipPath={`url(#${clip})`}>
              {/* Water body with two crests drifting at different speeds. */}
              <g transform="translate(0 18)">
                <g className="tank-level">
                  <g transform="translate(110,140)">
                    <path
                      className="tank-wave-a"
                      d="M-180 0 q45 -10 90 0 t90 0 t90 0 t90 0 t90 0 t90 0 t90 0 t90 0 V200 H-180Z"
                      fill={`url(#${water})`}
                    />
                  </g>
                  <g transform="translate(110,147)">
                    <path
                      className="tank-wave-b"
                      d="M-180 0 q45 -9 90 0 t90 0 t90 0 t90 0 t90 0 t90 0 t90 0 t90 0 V200 H-180Z"
                      fill="#fff"
                      fillOpacity=".2"
                    />
                  </g>
                </g>
              </g>

              {/* Bubbles drifting up through the water. */}
              <circle className="tank-bubble" style={{ "--i": 0 } as React.CSSProperties} cx="145" cy="262" r="3.5" fill="#fff" fillOpacity=".8" />
              <circle className="tank-bubble" style={{ "--i": 1 } as React.CSSProperties} cx="195" cy="266" r="3" fill="#fff" fillOpacity=".8" />
              <circle className="tank-bubble" style={{ "--i": 2 } as React.CSSProperties} cx="245" cy="262" r="4" fill="#fff" fillOpacity=".8" />

              {/* Glass shading and highlight */}
              <rect x="110" y="40" width="180" height="250" fill={`url(#${shade})`} />
              <rect x="126" y="84" width="12" height="170" rx="6" fill="#fff" fillOpacity=".28" />
            </g>

            {/* Cylinder outline, lid and cap */}
            <path d="M110 70 L110 270 A90 22 0 0 0 290 270 L290 70" fill="none" stroke="#7CC4EA" strokeWidth="2.5" />
            <ellipse cx="200" cy="70" rx="90" ry="22" fill="rgba(255,255,255,.14)" stroke="#9AD3F0" strokeWidth="2.5" />
            <ellipse cx="200" cy="65" rx="26" ry="7" fill="#CBD5E1" />

            {/* Pipe and tap */}
            <path d="M200 292 V372 H330" fill="none" stroke="#7C93AD" strokeWidth="12" strokeLinecap="round" strokeLinejoin="round" />
            <path
              d="M200 292 V372 H330"
              fill="none"
              stroke="#38BDF8"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray="8 10"
            />
            <rect x="322" y="360" width="34" height="24" rx="5" fill="#2F6DA8" />
            <rect x="335" y="346" width="10" height="16" rx="3" fill="#E2E8F0" />
            <rect x="326" y="343" width="28" height="7" rx="3.5" fill="#F97316" />

            {/* Tap drip, puddle and expanding ripples */}
            <path d="M340 384 v6" stroke="#38BDF8" strokeWidth="3" strokeLinecap="round" />
            <circle className="tank-drip" cx="340" cy="394" r="3.5" fill="#67E8F9" />
            <ellipse cx="340" cy="424" rx="34" ry="7" fill="#0B4F8A" />
            <ellipse cx="340" cy="424" rx="34" ry="7" fill="none" stroke="#67E8F9" strokeWidth="2" />
            <ellipse className="tank-ripple-a" cx="340" cy="424" rx="16" ry="3.5" fill="none" stroke="#67E8F9" strokeWidth="1.5" />
            <ellipse className="tank-ripple-b" cx="340" cy="424" rx="16" ry="3.5" fill="none" stroke="#67E8F9" strokeWidth="1.5" />
          </svg>
        </div>
      </div>

      {/* Example receipt chip — decorative, no client data. */}
      <div className="tank-float pointer-events-none absolute -left-2 bottom-12 flex items-center gap-2 rounded-xl border border-line bg-card px-3.5 py-2.5 text-sm font-semibold text-ink shadow-sm md:-left-6">
        <span className="grid size-6 place-items-center rounded-full bg-brand text-onbrand">
          <Check className="size-3.5" strokeWidth={3.5} aria-hidden />
        </span>
        Invoice paid
      </div>
    </div>
  );
}

export default WaterTank;
