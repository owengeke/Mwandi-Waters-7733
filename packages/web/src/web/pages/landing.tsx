import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ArrowRight, Check, CircleX, CreditCard, Droplet, MessageCircle, Search } from "lucide-react";
import { BrandMark } from "../components/app-shell";
import { ThemeToggle } from "../components/theme-switcher";
import { Modal } from "../components/modal";
import { Reveal } from "../components/reveal";
import { WaterTank } from "../components/water-tank";
import { Field, FormError, Input, PrimaryButton } from "../components/form";
import { StatusBadge } from "../components/status-badge";
import { useApplyConnection, useMe, useTrackApplication } from "../queries/portal";
import { formatKES } from "../lib/format";
import { cn } from "../lib/utils";

function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : "Something went wrong. Please try again.";
}

/* ---------------- Navbar ---------------- */

function Navbar({ onTrack }: { onTrack: () => void }) {
  const me = useMe();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header
      className={cn(
        "sticky top-0 z-30 border-b border-line backdrop-blur-md transition-colors duration-200",
        scrolled ? "bg-bg/90" : "bg-bg/75",
      )}
      style={{ top: "env(safe-area-inset-top, 0px)" }}
    >
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-x-0 top-full h-5 bg-linear-to-b from-black/10 to-transparent transition-opacity duration-300 dark:from-black/40",
          scrolled ? "opacity-100" : "opacity-0",
        )}
      />
      <div className="mx-auto flex h-[68px] max-w-6xl items-center justify-between gap-2 px-4 sm:gap-3 sm:px-5">
        <Link
          to="/"
          className="flex min-h-11 shrink-0 items-center gap-2.5 font-head text-base font-extrabold tracking-tight text-ink sm:text-lg"
        >
          <BrandMark className="size-8" />
          <span className="whitespace-nowrap">Mwandi Waters</span>
        </Link>
        <nav className="hidden items-center gap-1 md:flex" aria-label="Main">
          <a
            href="#how-it-works"
            className="inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-semibold text-mute transition-colors hover:bg-soft hover:text-ink"
          >
            How it works
          </a>
          <Link
            to="/login"
            className="inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-semibold text-mute transition-colors hover:bg-soft hover:text-ink"
          >
            Pay your bill
          </Link>
          <button
            type="button"
            onClick={onTrack}
            className="inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-semibold text-mute transition-colors hover:bg-soft hover:text-ink"
          >
            Track application
          </button>
        </nav>
        <div className="flex shrink-0 items-center gap-2">
          <ThemeToggle />
          {me.data ? (
            <Link
              to={me.data.home}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-brand px-3 text-[13px] font-semibold text-onbrand transition hover:-translate-y-0.5 hover:opacity-90 active:scale-[0.98] sm:px-5 sm:text-sm"
            >
              Dashboard <ArrowRight className="hidden size-3.5 sm:block" aria-hidden />
            </Link>
          ) : (
            <Link
              to="/login"
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand px-4 text-[13px] font-semibold text-onbrand transition hover:-translate-y-0.5 hover:opacity-90 active:scale-[0.98] sm:px-5 sm:text-sm"
            >
              Sign in
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}

/* ---------------- Apply modal ---------------- */

function ApplyModal({ open, onClose, onTrack }: { open: boolean; onClose: () => void; onTrack: (ref: string) => void }) {
  const apply = useApplyConnection();
  const [form, setForm] = useState({ fullName: "", phoneNumber: "", physicalAddress: "" });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const close = () => onClose();

  const ref = apply.data?.referenceNumber;

  // Reset only once the close animation has finished, so the dialog doesn't
  // flash an empty form on its way out.
  const resetForm = () => {
    if (!apply.isSuccess) return;
    apply.reset();
    setForm({ fullName: "", phoneNumber: "", physicalAddress: "" });
  };

  return (
    <Modal
      open={open}
      onClose={close}
      onAfterClose={resetForm}
      title={ref ? "Application received" : "Apply for a new connection"}
      description={ref ? undefined : "Tell us who you are and where the meter should go. A surveyor will review it within 3 working days."}
    >
      {ref ? (
        <div className="space-y-6">
          <div className="rounded-xl border border-primary/25 bg-primary/6 p-5 text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">Your reference number</p>
            <p className="mt-2 font-display text-3xl font-semibold tracking-tight text-primary">{ref}</p>
            <p className="mt-2 text-sm text-muted-foreground">Keep this — you'll need it to track your application.</p>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={close} className="h-11 rounded-lg border px-5 text-sm font-semibold hover:bg-muted">
              Done
            </button>
            <PrimaryButton type="button" onClick={() => { close(); onTrack(ref); }}>
              Track this application
            </PrimaryButton>
          </div>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            apply.mutate(form);
          }}
        >
          <Field label="Full name" htmlFor="apply-name">
            <Input id="apply-name" autoComplete="name" required minLength={2} value={form.fullName} onChange={set("fullName")} placeholder="e.g. Jane Doe" />
          </Field>
          <Field label="Phone number" htmlFor="apply-phone" hint="We'll text updates to this number.">
            <Input id="apply-phone" type="tel" inputMode="tel" autoComplete="tel" required value={form.phoneNumber} onChange={set("phoneNumber")} placeholder="0712 000 000" />
          </Field>
          <Field label="Physical address" htmlFor="apply-address" hint="Plot number, street and area, plus a landmark if it helps.">
            <textarea
              id="apply-address"
              aria-label="Physical address"
              required
              minLength={5}
              rows={3}
              value={form.physicalAddress}
              onChange={set("physicalAddress")}
              placeholder="e.g. Plot 12, Market Road, near the shopping centre"
              className="w-full resize-none rounded-lg border border-input bg-card px-3.5 py-2.5 text-[15px] placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none focus:ring-4 focus:ring-primary/15"
            />
          </Field>
          <FormError>{apply.error ? errorMessage(apply.error) : null}</FormError>
          <PrimaryButton type="submit" loading={apply.isPending} className="w-full">
            {apply.isPending ? "Submitting..." : "Submit application"}
          </PrimaryButton>
        </form>
      )}
    </Modal>
  );
}

/* ---------------- Track modal ---------------- */

const STEPS = [
  { status: "PENDING_REVIEW", label: "Submitted", detail: "Under review by our team" },
  { status: "APPROVED_PENDING_PAYMENT", label: "Approved", detail: "Installation fee due" },
  { status: "PAID", label: "Fee paid", detail: "Scheduling your installation" },
  { status: "INSTALLED", label: "Connected", detail: "Meter installed, water on" },
] as const;

type TrackResult = NonNullable<ReturnType<typeof useTrackApplication>["data"]>;

function Timeline({ result }: { result: TrackResult }) {
  if (result.status === "REJECTED") {
    return (
      <div className="flex gap-3 rounded-xl border border-destructive/30 bg-destructive/6 p-4">
        <CircleX className="mt-0.5 size-5 shrink-0 text-destructive" />
        <div>
          <p className="font-semibold text-foreground">Application not approved</p>
          <p className="mt-1 text-sm text-muted-foreground">Contact our office for details.</p>
        </div>
      </div>
    );
  }
  const current = STEPS.findIndex((s) => s.status === result.status);
  return (
    <ol className="space-y-0">
      {STEPS.map((s, i) => {
        const done = i < current || result.status === "INSTALLED";
        const active = i === current && result.status !== "INSTALLED";
        return (
          <li key={s.status} className="relative flex gap-3.5 pb-5 last:pb-0">
            {i < STEPS.length - 1 && (
              <span
                className={cn(
                  "line-draw absolute left-[11px] top-7 h-[calc(100%-1.5rem)] w-0.5",
                  done ? "bg-primary" : "bg-border",
                )}
                style={{ "--i": i } as React.CSSProperties}
                aria-hidden
              />
            )}
            <span
              style={{ "--i": i } as React.CSSProperties}
              className={cn(
                "tick relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full border-2",
                done && "border-primary bg-primary text-primary-foreground",
                active && "pulse-dot border-primary bg-card ring-4 ring-primary/15",
                !done && !active && "border-border bg-card",
              )}
            >
              {done ? <Check className="size-3.5" strokeWidth={3} /> : active ? <span className="size-2 rounded-full bg-primary" /> : null}
            </span>
            <div className="-mt-0.5">
              <p className={cn("text-sm font-semibold", !done && !active ? "text-muted-foreground" : "text-foreground")}>{s.label}</p>
              <p className="text-xs text-muted-foreground">
                {active && s.status === "APPROVED_PENDING_PAYMENT" && result.installationFeeKes != null
                  ? `Pay ${formatKES(result.installationFeeKes)} via M-Pesa to continue`
                  : s.detail}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function TrackModal({ open, onClose, track, value, setValue }: {
  open: boolean;
  onClose: () => void;
  track: ReturnType<typeof useTrackApplication>;
  value: string;
  setValue: (v: string) => void;
}) {
  const result = track.data;

  return (
    <Modal open={open} onClose={onClose} title="Track your application" description="Enter the reference number we gave you when you applied.">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          track.mutate({ referenceNumber: value });
        }}
      >
        <label htmlFor="track-ref" className="sr-only">Reference number</label>
        <Input
          id="track-ref"
          value={value}
          onChange={(e) => setValue(e.target.value.toUpperCase())}
          placeholder="REQ-0001"
          required
          autoComplete="off"
          spellCheck={false}
          className="tracking-tight"
        />
        <PrimaryButton type="submit" loading={track.isPending} className="shrink-0">
          {!track.isPending && <Search className="size-4" />}
          Track
        </PrimaryButton>
      </form>

      <div className="mt-5">
        <FormError>{track.error ? errorMessage(track.error) : null}</FormError>
        {result && !track.isPending && (
          <div className="rise space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/40 p-4">
              <div>
                <span className="text-base font-semibold text-primary">{result.referenceNumber}</span>
                <p className="mt-0.5 text-sm text-muted-foreground">Application status</p>
              </div>
              <StatusBadge status={result.status} />
            </div>
            <Timeline result={result} />
          </div>
        )}
      </div>
    </Modal>
  );
}

const FACTS = [
  {
    title: "One flat rate",
    body: "KES 150 per unit. No tiers and no surprises on your bill.",
    Icon: Droplet,
  },
  {
    title: "Pay by M-Pesa",
    body: "Use Paybill 522 533 with your account number, or pay online.",
    Icon: CreditCard,
  },
  {
    title: "Bills on WhatsApp",
    body: "Every invoice and receipt reaches your phone as soon as it is issued.",
    Icon: MessageCircle,
  },
];

const HOW = [
  { title: "Apply online", body: "Tell us who you are and where the property is." },
  { title: "Site survey", body: "Our team visits and approves the connection." },
  { title: "Pay the fee", body: "Pay the installation fee by M-Pesa Paybill." },
  { title: "Meter installed", body: "Water flows and you can sign in to your account." },
];

/* ---------------- Page ---------------- */

export const Landing = function Landing() {
  const [applyOpen, setApplyOpen] = useState(false);
  const [trackOpen, setTrackOpen] = useState(false);
  const [trackRef, setTrackRef] = useState("");
  const track = useTrackApplication();

  const openTrack = () => setTrackOpen(true);

  return (
    <div className="min-h-dvh bg-bg font-body text-ink">
      <Navbar onTrack={openTrack} />

      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-12 px-5 py-16 md:grid-cols-2 md:py-24">
          <div style={{ "--anim-step": "100ms" } as React.CSSProperties}>
            <h1 className="anim-up font-head text-[2.5rem] font-extrabold leading-[1.05] tracking-tight text-ink sm:text-5xl xl:text-6xl">
              Water Connection Services <span className="whitespace-nowrap text-brand">Made Simple</span>
            </h1>
            <p
              className="anim-up mt-6 max-w-md text-lg leading-relaxed text-mute"
              style={{ "--i": 1 } as React.CSSProperties}
            >
              Apply for a new connection, follow every step from survey to meter installation, and manage your bills from your phone.
            </p>
            <div className="anim-up mt-9 flex flex-wrap gap-3" style={{ "--i": 2 } as React.CSSProperties}>
              <button
                type="button"
                onClick={() => setApplyOpen(true)}
                className="inline-flex min-h-[52px] items-center justify-center rounded-lg bg-brand px-7 font-semibold text-onbrand transition hover:opacity-90"
              >
                Apply for New Connection
              </button>
              <button
                type="button"
                onClick={openTrack}
                className="inline-flex min-h-[52px] items-center justify-center rounded-lg border border-line bg-card px-7 font-semibold text-ink transition-colors hover:border-brand"
              >
                Track Application
              </button>
            </div>
            <p className="anim-up mt-6 text-sm text-mute" style={{ "--i": 3 } as React.CSSProperties}>
              Already a customer?{" "}
              <Link to="/login" className="font-semibold text-brand hover:underline">
                Sign in with your phone or account number
              </Link>
            </p>
          </div>
          <div
            className="anim-right"
            style={{ "--i": 1, "--anim-step": "100ms" } as React.CSSProperties}
          >
            <WaterTank />
          </div>
        </section>

        <section id="pay-your-bill" className="border-y border-line bg-card" aria-label="Why Mwandi Waters">
          <Reveal className="mx-auto grid max-w-6xl divide-y divide-line px-5 md:grid-cols-3 md:divide-x md:divide-y-0">
            {FACTS.map(({ title, body, Icon }, i) => (
              <div
                key={title}
                className={cn("flex gap-4 py-8", i === 0 && "md:pr-8", i === 1 && "md:px-8", i === 2 && "md:pl-8")}
              >
                <span className="grid size-11 flex-none place-items-center rounded-lg bg-soft text-brand">
                  <Icon className="size-[22px]" strokeWidth={2} aria-hidden />
                </span>
                <div>
                  <h2 className="font-head text-lg font-bold text-ink">{title}</h2>
                  <p className="mt-1 text-mute">{body}</p>
                </div>
              </div>
            ))}
          </Reveal>
        </section>

        <section id="how-it-works" className="mx-auto max-w-6xl scroll-mt-24 px-5 py-20">
          <Reveal>
            <h2 className="font-head text-3xl font-extrabold tracking-tight text-ink">
              How a new connection works
            </h2>
          </Reveal>
          <Reveal delay={1} className="relative mt-12">
            <div aria-hidden className="absolute left-5 right-5 top-5 hidden h-px md:block">
              <div className="line-draw-x h-full w-full bg-line" />
            </div>
            <ol className="reveal-steps relative grid gap-10 md:grid-cols-4 md:gap-6">
              {HOW.map((step, i) => (
                <li key={step.title} className="relative" style={{ "--i": i } as React.CSSProperties}>
                  <span className="relative grid size-10 place-items-center rounded-full bg-brand font-head font-extrabold text-onbrand ring-4 ring-bg">
                    {i + 1}
                  </span>
                  <h3 className="mt-4 font-head text-lg font-bold text-ink">{step.title}</h3>
                  <p className="mt-1 text-mute">{step.body}</p>
                </li>
              ))}
            </ol>
          </Reveal>
        </section>

        <section className="px-5 pb-20">
          <Reveal className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 rounded-3xl bg-brand p-8 text-onbrand md:flex-row md:items-center md:p-12">
            <div>
              <h2 className="font-head text-3xl font-extrabold tracking-tight">Ready to get connected?</h2>
              <p className="mt-2 opacity-90">Apply in a few minutes. We will keep you updated on WhatsApp.</p>
            </div>
            <button
              type="button"
              onClick={() => setApplyOpen(true)}
              className="inline-flex min-h-[52px] shrink-0 items-center justify-center rounded-lg bg-card px-7 font-semibold text-ink transition hover:opacity-90"
            >
              Apply for New Connection
            </button>
          </Reveal>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-8 text-sm text-mute">
          <span>Mwandi Waters. Clean &amp; Reliable Water Services.</span>
          <span>Serving Mwandi and surrounding estates.</span>
        </div>
      </footer>

      <ApplyModal
        open={applyOpen}
        onClose={() => setApplyOpen(false)}
        onTrack={(ref) => {
          setTrackRef(ref);
          track.mutate({ referenceNumber: ref });
          setTrackOpen(true);
        }}
      />
      <TrackModal open={trackOpen} onClose={() => setTrackOpen(false)} track={track} value={trackRef} setValue={setTrackRef} />
    </div>
  );
};

export default Landing;