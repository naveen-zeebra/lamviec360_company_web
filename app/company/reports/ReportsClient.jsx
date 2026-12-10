"use client";

/**
 * OTH-FR-008 / 009 / 010: recruitment reports for the employer.
 * Figures come from the daily snapshot (Vietnam date) or, before the first one, are computed live.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import RequirePermission from "../../../components/company/RequirePermission";
import { Button } from "../../../components/ds";
import Icon from "../../../components/ds/Icon";
import Skeleton from "../../../components/ds/Skeleton";
import Toast, { useToast } from "../../../components/ds/Toast";
import { useLang, tr } from "../../../utils/lang";
import { getRecruitmentReport, exportRecruitmentReportCsv } from "../../../lib/api/companyApi";
import { downloadCsv, dateStamp } from "../../../lib/downloadCsv";

const STAGE_VI = {
  applied: "Đã ứng tuyển",
  screening: "Sàng lọc",
  shortlisted: "Danh sách ngắn",
  interviewing: "Phỏng vấn",
  offer: "Đề nghị",
  hired: "Đã tuyển",
  on_hold: "Tạm giữ",
  rejected: "Từ chối",
  withdrawn: "Đã rút",
};
const TREND_DAYS = [7, 30, 90];

function stageName(lang, key, labels) {
  return tr(lang, STAGE_VI[key] || key, (labels && labels[key]) || key);
}

function days(lang, v) {
  if (v === null || v === undefined) return "—";
  return tr(lang, `${v} ngày`, `${v} d`);
}

function Kpi({ label, value, hint, tone = "" }) {
  return (
    <div className="flex flex-col gap-1 rounded-md bg-sunken p-4">
      <span className="text-xs text-faint">{label}</span>
      <strong className={`text-2xl leading-[1.1] font-bold ${tone}`}>{value}</strong>
      {hint && <span className="text-[11px] text-muted">{hint}</span>}
    </div>
  );
}

function Funnel({ lang, data }) {
  const stages = data.funnel_stages || [];
  const funnel = data.totals.funnel || {};
  const top = Math.max(1, funnel[stages[0]] || 0);
  return (
    <div className="flex flex-col gap-2.5">
      {stages.map((s, i) => {
        const n = funnel[s] || 0;
        const conv = i > 0 ? data.totals.conversion?.[`${stages[i - 1]}->${s}`] : null;
        const avg = data.totals.avg_days_in_stage?.[s];
        return (
          <div key={s} className="grid grid-cols-[130px_1fr_150px] items-center gap-3 text-sm max-md:grid-cols-[100px_1fr]">
            <span className="font-semibold text-ink">{stageName(lang, s, data.stage_labels)}</span>
            <div className="h-7 overflow-hidden rounded-md bg-sunken" title={`${n}`}>
              <div
                className="flex h-full items-center rounded-md bg-brand px-2 text-xs font-bold text-white transition-all"
                style={{ width: `${Math.max(n ? 6 : 0, (100 * n) / top)}%` }}
              >
                {n > 0 ? n : ""}
              </div>
            </div>
            <span className="text-xs text-muted max-md:col-span-2 max-md:pl-[112px]">
              {i > 0 && (conv === null || conv === undefined ? "—" : `${conv}% ${tr(lang, "chuyển tiếp", "converted")}`)}
              {avg !== undefined && avg !== null ? `${i > 0 ? " · " : ""}${tr(lang, "TB", "avg")} ${days(lang, avg)}` : ""}
            </span>
          </div>
        );
      })}
      {!funnel[stages[0]] && (
        <p className="text-sm text-muted">{tr(lang, "Chưa có hồ sơ ứng tuyển nào.", "No applications yet.")}</p>
      )}
    </div>
  );
}

function Trend({ lang, points }) {
  if (!points?.length) {
    return (
      <p className="text-sm text-muted">
        {tr(
          lang,
          "Số liệu theo ngày sẽ xuất hiện sau lần tổng hợp hằng ngày đầu tiên.",
          "Daily history appears after the first daily snapshot has run."
        )}
      </p>
    );
  }
  const max = Math.max(1, ...points.map((p) => p.applications_total));
  return (
    <div>
      <div className="flex h-32 items-end gap-1">
        {points.map((p) => (
          <div
            key={p.date}
            className="flex-1 rounded-t bg-brand/70 hover:bg-brand"
            style={{ height: `${Math.max(3, (100 * p.applications_total) / max)}%` }}
            title={`${p.date}: ${p.applications_total} ${tr(lang, "hồ sơ", "applications")}, ${p.hired_count} ${tr(lang, "đã tuyển", "hired")}, ${p.stalled_count} ${tr(lang, "tồn đọng", "stalled")}`}
          />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-faint">
        <span>{points[0].date}</span>
        <span>{points[points.length - 1].date}</span>
      </div>
    </div>
  );
}

function ReportsInner() {
  const [lang] = useLang();
  const [jobId, setJobId] = useState("");
  const [trendDays, setTrendDays] = useState(30);
  const [data, setData] = useState(null);
  const [jobOptions, setJobOptions] = useState([]);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [toast, setToast] = useToast();

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await getRecruitmentReport({ jobId: jobId || undefined, days: trendDays });
      const d = res?.data || res;
      setData(d);
      if (!jobId) setJobOptions((d.jobs || []).map((j) => ({ id: j.job_id, title: j.title })));
    } catch (e) {
      setError(e.message || tr(lang, "Không tải được báo cáo", "Could not load the report"));
    }
  }, [jobId, trendDays, lang]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const csv = await exportRecruitmentReportCsv({ jobId: jobId || undefined });
      if (typeof csv !== "string" || !csv.trim()) throw new Error(tr(lang, "Tệp xuất rỗng", "The export is empty"));
      downloadCsv(csv, `recruitment-report-${jobId ? `job-${jobId}-` : ""}${dateStamp()}.csv`);
      setToast(tr(lang, "Đã tải báo cáo CSV", "Report downloaded"));
    } catch (e) {
      setToast(e.message || tr(lang, "Không xuất được báo cáo", "Could not export the report"));
    } finally {
      setExporting(false);
    }
  };

  const totals = data?.totals;

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="mb-1.5 text-2xl font-extrabold">{tr(lang, "Báo cáo tuyển dụng", "Recruitment reports")}</h1>
          <p className="text-sm text-muted">
            {tr(
              lang,
              "Phễu tuyển dụng, thời gian ở mỗi giai đoạn và thời gian tuyển dụng. Cập nhật mỗi ngày.",
              "Hiring funnel, time in each stage and time-to-hire. Updated daily."
            )}
            {data?.as_of && (
              <span className="ml-1 text-faint">
                ({tr(lang, "Ngày", "As of")} {data.as_of}
                {data.source !== "snapshot" ? tr(lang, ", số liệu trực tiếp", ", live figures") : ""})
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={jobId}
            onChange={(e) => setJobId(e.target.value)}
            className="h-9 rounded-md border border-line bg-card px-3 text-sm"
            aria-label={tr(lang, "Lọc theo tin tuyển dụng", "Filter by job")}
          >
            <option value="">{tr(lang, "Tất cả tin tuyển dụng", "All jobs")}</option>
            {jobOptions.map((j) => (
              <option key={j.id} value={j.id}>
                {j.title}
              </option>
            ))}
          </select>
          <Button variant="secondary" size="sm" onClick={exportCsv} disabled={exporting || !data}>
            <Icon name="download" size={14} />
            {exporting ? tr(lang, "Đang xuất…", "Exporting…") : tr(lang, "Xuất CSV", "Export CSV")}
          </Button>
        </div>
      </div>

      {error && <p className="mb-6 rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}

      {!data ? (
        !error && (
          <div className="grid grid-cols-4 gap-3 max-lg:grid-cols-2">
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} height={84} />
            ))}
          </div>
        )
      ) : (
        <>
          <div className="mb-8 grid grid-cols-4 gap-3 max-lg:grid-cols-2">
            <Kpi label={tr(lang, "Hồ sơ ứng tuyển", "Applications")} value={totals.applications_total} />
            <Kpi label={tr(lang, "Đã tuyển", "Hired")} value={totals.hired_count} />
            <Kpi
              label={tr(lang, "Thời gian tuyển TB", "Avg time to hire")}
              value={days(lang, totals.avg_time_to_hire_days)}
              hint={tr(lang, "Từ lúc đăng tin đến khi chọn ứng viên", "From job published to candidate hired")}
            />
            <Kpi
              label={tr(lang, "Ứng viên tồn đọng", "Stalled candidates")}
              value={totals.stalled_count}
              tone={totals.stalled_count > 0 ? "text-amber-700" : ""}
              hint={
                totals.stalled_count > 0 ? (
                  <Link href="/company/candidates?stalled=1" className="font-semibold text-brand no-underline">
                    {tr(lang, "Xem ngay", "Review them")} →
                  </Link>
                ) : null
              }
            />
          </div>

          <div className="mb-8 grid grid-cols-[3fr_2fr] gap-6 max-lg:grid-cols-1">
            <section className="rounded-lg border border-line bg-card p-5 shadow-xs">
              <h2 className="mb-4 text-lg font-bold">{tr(lang, "Phễu tuyển dụng", "Hiring funnel")}</h2>
              <Funnel lang={lang} data={data} />
            </section>
            <section className="rounded-lg border border-line bg-card p-5 shadow-xs">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold">{tr(lang, "Hồ sơ theo ngày", "Applications by day")}</h2>
                <div className="flex gap-1">
                  {TREND_DAYS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setTrendDays(d)}
                      className={`rounded-md px-2 py-1 text-xs font-bold ${trendDays === d ? "bg-brand text-white" : "text-muted hover:bg-sunken"}`}
                    >
                      {d}d
                    </button>
                  ))}
                </div>
              </div>
              <Trend lang={lang} points={data.trend} />
            </section>
          </div>

          <section className="rounded-lg border border-line bg-card shadow-xs">
            <h2 className="p-5 pb-3 text-lg font-bold">{tr(lang, "Theo tin tuyển dụng", "By job")}</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-y border-line bg-sunken/50 text-left text-xs text-muted">
                    <th className="px-5 py-2 font-semibold">{tr(lang, "Tin tuyển dụng", "Job")}</th>
                    <th className="px-3 py-2 text-right font-semibold">{tr(lang, "Hồ sơ", "Applications")}</th>
                    <th className="px-3 py-2 text-right font-semibold">{tr(lang, "Ứng tuyển → Sàng lọc", "Applied → Screening")}</th>
                    <th className="px-3 py-2 text-right font-semibold">{tr(lang, "Phỏng vấn", "Interviewed")}</th>
                    <th className="px-3 py-2 text-right font-semibold">{tr(lang, "Đã tuyển", "Hired")}</th>
                    <th className="px-3 py-2 text-right font-semibold">{tr(lang, "Thời gian tuyển TB", "Avg time to hire")}</th>
                    <th className="px-5 py-2 text-right font-semibold">{tr(lang, "Tồn đọng", "Stalled")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.jobs.map((j) => (
                    <tr key={j.job_id} className="border-b border-line/60 last:border-0">
                      <td className="px-5 py-2.5">
                        <Link href={`/company/candidates?job=${j.job_id}`} className="font-semibold text-ink no-underline hover:text-brand">
                          {j.title}
                        </Link>
                        <span className="ml-2 text-[11px] uppercase text-faint">{j.status}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right">{j.applications_total}</td>
                      <td className="px-3 py-2.5 text-right">
                        {j.conversion?.["applied->screening"] == null ? "—" : `${j.conversion["applied->screening"]}%`}
                      </td>
                      <td className="px-3 py-2.5 text-right">{j.funnel?.interviewing || 0}</td>
                      <td className="px-3 py-2.5 text-right">{j.hired_count}</td>
                      <td className="px-3 py-2.5 text-right">{days(lang, j.avg_time_to_hire_days)}</td>
                      <td className={`px-5 py-2.5 text-right ${j.stalled_count ? "font-bold text-amber-700" : ""}`}>{j.stalled_count}</td>
                    </tr>
                  ))}
                  {!data.jobs.length && (
                    <tr>
                      <td colSpan={7} className="px-5 py-8 text-center text-muted">
                        {tr(lang, "Chưa có tin tuyển dụng nào.", "No jobs yet.")}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      <Toast msg={toast} />
    </>
  );
}

export default function ReportsClient() {
  return (
    <RequirePermission action="reports.view">
      <ReportsInner />
    </RequirePermission>
  );
}
