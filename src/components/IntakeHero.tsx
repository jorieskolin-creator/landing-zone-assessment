import React from "react";

export const IntakeHero: React.FC<{
  loading: boolean;
  onSimulate: () => void;
}> = ({ loading, onSimulate }) => (
  <section className="lz-meta">
    <p className="lz-kicker !mb-3">Evidence-led cloud assessment</p>
    <h1 className="max-w-3xl text-[clamp(30px,4.5vw,52px)] leading-tight tracking-[-0.04em] font-bold text-[var(--lz-ink)]">
      Landing Zone Assessment Engine
    </h1>
    <p className="mt-3 max-w-2xl text-base leading-relaxed text-[var(--lz-ink2)] sm:text-lg">
      Assess a defined cloud estate across Landing Zone design areas A–H. The engine verifies findings against your evidence and recommends a roadmap only when the Quality Gate permits it.
    </p>
    <div className="mt-5 flex flex-wrap items-center gap-2.5">
      <a
        href="/Landing_Zone_Assessment_Summary_Report.html"
        target="_blank"
        rel="noopener noreferrer"
        className="lz-btn inline-flex items-center gap-2"
      >
        Example Summary Report
      </a>
      <a
        href="/Landing_Zone_Assessment_Master_Data_Report.html"
        target="_blank"
        rel="noopener noreferrer"
        className="lz-btn inline-flex items-center gap-2"
      >
        Example Master Data
      </a>
      <button
        type="button"
        onClick={onSimulate}
        disabled={loading}
        className="lz-btn"
        title="Runs the assessment using bundled synthetic Azure evidence and configured model providers"
      >
        Run Azure demo
      </button>
    </div>
    <p className="mt-4 text-sm text-[var(--lz-muted)]">
      The demo uses synthetic evidence and runs the assessment. The example reports open without starting a run.
    </p>
  </section>
);
