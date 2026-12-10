"use client";
import { useEffect, useState } from "react";
import { tr } from "../../../utils/lang";
import Link from "next/link";
import { Button } from "../../../components/ds";
import Icon from "../../../components/ds/Icon";
import Skeleton from "../../../components/ds/Skeleton";
import StatusBadge from "../../../components/company/StatusBadge";
import EmployerDashboardBanner from "../../../components/company/EmployerDashboardBanner";
import { useLang, t } from "../../../utils/lang";
import {
  getAuth,
  getDashboard,
  listJobs,
  listCandidates,
  getPipelineStages,
  can,
  syncCompanyWithBackend,
  listPendingFeedback,
} from "../../../lib/companyStore";

const sectionHead = "mb-4 flex items-center justify-between";
const sectionH2 = "text-lg font-bold";
const viewLink = "flex items-center gap-1 text-sm font-semibold no-underline";
const stat = "flex flex-col gap-1 rounded-md bg-sunken p-4";
const statLabel = "text-xs text-faint";
const statValue = "text-2xl leading-[1.1] font-bold";

export default function OverviewClient() {
  const [lang] = useLang();
  const [data, setData] = useState(null);
  // OTH-FR-007: interviews where the signed-in person still owes feedback
  const [pendingFeedback, setPendingFeedback] = useState([]);

  useEffect(() => {
    listPendingFeedback("mine").then(setPendingFeedback).catch(() => setPendingFeedback([]));
  }, []);

  useEffect(() => {
    const refresh = () => {
      setData({
        auth: getAuth(),
        dash: getDashboard(),
        jobs: listJobs(),
        candidates: listCandidates(),
      });
    };
    refresh();
    syncCompanyWithBackend().then(refresh).catch(console.warn);
    if (typeof window !== "undefined") {
      window.addEventListener("lv360-store", refresh);
      return () => window.removeEventListener("lv360-store", refresh);
    }
  }, []);

  if (!data) {
    return (
      <>
        <div className="mb-6 grid grid-cols-3 gap-3 max-lg:grid-cols-2">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className={stat}>
              <Skeleton width={70} height={12} />
              <Skeleton width={44} height={26} style={{ marginTop: 8 }} />
            </div>
          ))}
        </div>
        <Skeleton height={200} />
      </>
    );
  }

  const { auth, dash, jobs, candidates } = data;
  const role = auth.role;
  const remaining = dash.quota.remaining === Infinity ? "∞" : dash.quota.remaining;
  const activeStages = getPipelineStages();
  const byStage = activeStages.map((s) => ({ stage: s, count: candidates.filter((c) => c.stage === s).length }));
  const recentJobs = jobs.filter((j) => j.status !== "Closed").slice(0, 4);

  return (
    <>
      <div className="mb-7">
        <h1 className="mb-1.5 text-2xl font-extrabold">
          {t(lang, "Welcome back")}
          {auth.name ? `, ${auth.name.split(" ")[0]}` : ""}
        </h1>
        <p className="text-base text-muted">{t(lang, "Here's what's happening with your hiring.")}</p>
      </div>

      <EmployerDashboardBanner lang={lang} />

      <div className="mb-8 grid grid-cols-3 gap-3 max-lg:grid-cols-2">
        <div className={stat}>
          <span className={statLabel}>{t(lang, "Active Jobs")}</span>
          <strong className={statValue}>{dash.activeJobs}</strong>
        </div>
        <div className={stat}>
          <span className={statLabel}>{t(lang, "Free Postings Left")}</span>
          <strong className={statValue}>{remaining}</strong>
        </div>
        <div className={stat}>
          <span className={statLabel}>{t(lang, "Applications")}</span>
          <strong className={statValue}>{dash.applications}</strong>
        </div>
        <div className={stat}>
          <span className={statLabel}>{t(lang, "Interviews This Week")}</span>
          <strong className={statValue}>{dash.interviewsThisWeek}</strong>
        </div>
        <div className={stat}>
          <span className={statLabel}>{t(lang, "Positions Filled (MTD)")}</span>
          <strong className={statValue}>{dash.filledMtd}</strong>
        </div>
        <div className={stat}>
          <span className={statLabel}>{t(lang, "Plan")}</span>
          <strong className="text-lg font-bold">{t(lang, dash.plan.name)}</strong>
        </div>
      </div>

      {dash.quota.limit !== Infinity && dash.quota.remaining <= 1 && (
        <div className="mb-8 flex flex-wrap items-center gap-5 rounded-lg border border-line bg-card p-5">
          <Icon name="alert-triangle" size={20} style={{ color: "var(--color-warning-fg)" }} />
          <div className="min-w-[200px] flex-1">
            <strong>{t(lang, "You're close to your free posting limit")}</strong>
            <p className="text-sm text-muted">
              {t(lang, "Used")} {dash.quota.used} / {dash.quota.limit}. {t(lang, "Upgrade to keep posting jobs.")}
            </p>
          </div>
          {can(role, "billing.manage") && (
            <Link href="/company/billing">
              <Button variant="primary" size="sm">
                {t(lang, "View Plans")}
              </Button>
            </Link>
          )}
        </div>
      )}

      {(pendingFeedback.length > 0 || candidates.some((c) => c.isStalled)) && (
        <section className="mb-8">
          <div className={sectionHead}>
            <h2 className={sectionH2}>{tr(lang, "Cần bạn xử lý", "Needs your attention")}</h2>
          </div>
          <div className="grid grid-cols-2 gap-3 max-lg:grid-cols-1">
            {pendingFeedback.length > 0 && (
              <div className="rounded-lg border border-rose-200 bg-card p-[18px] shadow-xs">
                <div className="mb-2 flex items-center gap-2 text-sm font-bold text-rose-800">
                  <Icon name="clock" size={18} />
                  {tr(lang, `Phản hồi phỏng vấn cần gửi (${pendingFeedback.length})`, `Interview feedback to give (${pendingFeedback.length})`)}
                </div>
                <ul className="flex flex-col gap-1.5">
                  {pendingFeedback.slice(0, 5).map((iv) => (
                    <li key={iv.id}>
                      <Link
                        href={`/company/candidates?candidate=${iv.application_id}&tab=interviews`}
                        className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm no-underline hover:bg-sunken"
                      >
                        <span className="truncate text-ink">
                          <strong>{iv.candidate_name}</strong> · {iv.round_name}
                          {iv.job_title ? <span className="text-muted"> · {iv.job_title}</span> : null}
                        </span>
                        {iv.is_feedback_overdue && (
                          <span className="shrink-0 rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                            {tr(lang, "Quá hạn", "Overdue")}
                          </span>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {candidates.some((c) => c.isStalled) && (
              <Link
                href="/company/candidates?stalled=1"
                className="flex flex-col gap-1 rounded-lg border border-amber-200 bg-card p-[18px] text-sm text-ink no-underline shadow-xs hover:border-amber-300"
              >
                <span className="flex items-center gap-2 font-bold text-amber-900">
                  <Icon name="alert-triangle" size={18} />
                  {tr(
                    lang,
                    `${candidates.filter((c) => c.isStalled).length} ứng viên bị tồn đọng`,
                    `${candidates.filter((c) => c.isStalled).length} stalled candidate(s)`
                  )}
                </span>
                <span className="text-xs text-muted">
                  {tr(lang, "Ở cùng một giai đoạn quá lâu. Xem và xử lý ngay.", "Stuck in the same stage too long. Review them now.")}
                </span>
              </Link>
            )}
          </div>
        </section>
      )}

      {/* Super Admin Configurable Banner Slot (EMP-FR-005) */}
      {/* <div className="mb-8 overflow-hidden rounded-xl border border-blue-200 bg-gradient-to-r from-blue-900 via-indigo-900 to-purple-900 p-6 text-white shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold text-blue-200 backdrop-blur-xs">
            <Icon name="sparkles" size={12} />
            <span>{t(lang, "LamViec360 Launch Benefit")}</span>
          </div>
          <h3 className="text-lg font-bold text-white">{t(lang, "Unlimited Free Job Postings for Verified Employers")}</h3>
          <p className="text-xs text-blue-100/80 max-w-xl">
            {t(lang, "Enjoy unlimited job openings throughout Phase 1 with AI resume parsing, candidate scoring, and structured interview pipelines.")}
          </p>
        </div>
        {can(role, "jobs.manage") && (
          <Link href="/company/jobs/new" className="shrink-0">
            <Button variant="secondary" size="sm" className="bg-white text-blue-900 hover:bg-blue-50 font-bold border-0">
              <Icon name="plus-circle" size={14} />
              <span>{t(lang, "Post a Job Now")}</span>
            </Button>
          </Link>
        )}
      </div> */}

      <section className="mb-8">
        <div className={sectionHead}>
          <h2 className={sectionH2}>{t(lang, "Quick Actions")}</h2>
        </div>
        <div className="grid grid-cols-3 gap-3 max-lg:grid-cols-1">
          {can(role, "jobs.manage") && (
            <Link href="/company/jobs/new" className="flex flex-col gap-2 rounded-lg border border-line bg-card p-[18px] text-sm font-semibold text-ink no-underline shadow-xs hover:border-line-brand hover:text-brand [&_span]:text-brand">
              <Icon name="plus-circle" size={20} />
              <span>{t(lang, "Post New Job")}</span>
            </Link>
          )}
          <Link href="/company/candidates" className="flex flex-col gap-2 rounded-lg border border-line bg-card p-[18px] text-sm font-semibold text-ink no-underline shadow-xs hover:border-line-brand hover:text-brand">
            <Icon name="users" size={20} />
            <span>{t(lang, "View Applications")}</span>
          </Link>
          {can(role, "team.manage") && (
            <Link href="/company/team" className="flex flex-col gap-2 rounded-lg border border-line bg-card p-[18px] text-sm font-semibold text-ink no-underline shadow-xs hover:border-line-brand hover:text-brand">
              <Icon name="user-plus" size={20} />
              <span>{t(lang, "Manage Team")}</span>
            </Link>
          )}
        </div>
      </section>

      <div className="grid grid-cols-2 gap-8 max-lg:grid-cols-1">
        <section className="mb-8">
          <div className={sectionHead}>
            <h2 className={sectionH2}>{t(lang, "Recent Jobs")}</h2>
            <Link href="/company/jobs" className={viewLink}>
              {t(lang, "View all")} <Icon name="arrow-right" size={14} />
            </Link>
          </div>
          {recentJobs.length ? (
            <div className="flex flex-col gap-2.5">
              {recentJobs.map((j) => {
                const count = candidates.filter((c) => c.jobId === j.id).length;
                return (
                  <Link key={j.id} href={`/company/jobs/${j.id}`} className="flex items-center gap-3 rounded-md border border-line p-2.5 text-inherit no-underline">
                    <div className="flex h-9 w-9 items-center justify-center rounded-md bg-blue-600 text-white">
                      <Icon name="briefcase" size={16} style={{ color: "#fff" }} />
                    </div>
                    <div className="flex flex-1 flex-col">
                      <strong className="text-[13px]">{j.title}</strong>
                      <span className="text-xs text-faint">
                        {j.department} · {count} {t(lang, "applicants")}
                      </span>
                    </div>
                    <StatusBadge kind="job" value={j.status} lang={lang} />
                  </Link>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-line bg-card px-6 py-14 text-center text-muted">
              <h3 className="text-lg">{t(lang, "No jobs yet")}</h3>
            </div>
          )}
        </section>

        <section className="mb-8">
          <div className={sectionHead}>
            <h2 className={sectionH2}>{t(lang, "Pipeline Snapshot")}</h2>
            <Link href="/company/candidates" className={viewLink}>
              {t(lang, "Open pipeline")} <Icon name="arrow-right" size={14} />
            </Link>
          </div>
          <div className="flex flex-col gap-2.5">
            {byStage.map((s) => (
              <div key={s.stage} className="flex items-center text-sm">
                <span className="w-[130px] text-muted">{t(lang, s.stage)}</span>
                <div className="mx-3 h-2 flex-1 overflow-hidden rounded-pill bg-sunken">
                  <i className="block h-full rounded-pill bg-brand" style={{ width: `${Math.min(100, s.count * 14)}%` }} />
                </div>
                <strong className="w-7 text-right">{s.count}</strong>
              </div>
            ))}
          </div>


        </section>
      </div>
    </>
  );
}
