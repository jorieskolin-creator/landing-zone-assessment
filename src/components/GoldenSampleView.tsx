import React from 'react';

export function GoldenSampleView() {
  return (
    <section className="lz-meta" aria-labelledby="golden-sample-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="lz-kicker !mb-2">Engine monitoring</p>
          <h1 id="golden-sample-title" className="text-3xl font-bold tracking-tight text-[var(--lz-ink)]">
            Golden Sample
          </h1>
        </div>
        <span className="rounded-full border border-[var(--lz-line)] bg-[var(--lz-soft)] px-3 py-1 text-xs font-semibold text-[var(--lz-muted)]">
          Preview · Monitoring not active
        </span>
      </div>
      <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[var(--lz-ink2)]">
        Golden Samples will compare repeatable assessment runs against approved evidence packs and reference summaries.
        This preview does not run assessments or collect results.
      </p>

      <h2 className="mt-7">Planned reference cases</h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="lz-info-card">
          <strong>Sparse evidence</strong>
          Verify that unproven controls stay unassessed and that the report withholds the roadmap when evidence is insufficient.
        </div>
        <div className="lz-info-card">
          <strong>Evidence-rich assessment</strong>
          Verify that findings cite the right sources and that warranted roadmap phases keep their deliverables and evidence basis.
        </div>
      </div>

      <div className="mt-5 rounded-xl border border-[var(--lz-line)] bg-[var(--lz-sage)] p-4 text-sm text-[var(--lz-ink2)]">
        <h3 className="font-bold text-[var(--lz-ink)]">No run history yet</h3>
        <p className="mt-1">Run comparisons will become available once monitoring is implemented and reference cases are approved.</p>
      </div>
    </section>
  );
}
