"use client";

/**
 * OTH-FR-007: a candidate's interviews, who still owes feedback, the 24-hour feedback deadline,
 * and the interviewer feedback form. The server decides who may submit; this only hides buttons.
 */
import React, { useCallback, useEffect, useState } from "react";
import Icon from "../../../../components/ds/Icon";
import Button from "../../../../components/ds/Button";
import { listCandidateInterviews, submitInterviewFeedback, updateInterview } from "../../../../lib/companyStore";
import { tr } from "../../../../utils/lang";

const RECOMMENDATIONS = [
  { value: "strong_yes", vi: "Rất nên tuyển", en: "Strong yes", cls: "bg-emerald-100 text-emerald-800 border-emerald-300" },
  { value: "yes", vi: "Nên tuyển", en: "Yes", cls: "bg-green-50 text-green-800 border-green-200" },
  { value: "no", vi: "Không nên", en: "No", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  { value: "strong_no", vi: "Chắc chắn không", en: "Strong no", cls: "bg-rose-100 text-rose-800 border-rose-300" },
];
const MODE_LABEL = {
  video: ["Gọi video", "Video call"],
  phone: ["Gọi điện", "Phone call"],
  onsite: ["Tại văn phòng", "On-site"],
};
const STATUS_LABEL = {
  scheduled: ["Đã lên lịch", "Scheduled", "bg-sky-50 text-sky-800 border-sky-200"],
  completed: ["Đã hoàn thành", "Completed", "bg-emerald-50 text-emerald-800 border-emerald-200"],
  cancelled: ["Đã hủy", "Cancelled", "bg-sunken text-muted border-line"],
};

export function formatDateTime(iso, lang) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(lang === "VN" || lang === "VI" ? "vi-VN" : "en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function recLabel(value, lang) {
  const r = RECOMMENDATIONS.find((x) => x.value === value);
  return r ? tr(lang, r.vi, r.en) : value;
}

function FeedbackForm({ lang, interview, onSaved, onCancel, setToast }) {
  const mine = interview.feedback.find((f) => f.author_email && interview.viewer_has_submitted);
  const [form, setForm] = useState({
    rating: mine?.rating || 0,
    recommendation: mine?.recommendation || "",
    strengths: mine?.strengths || "",
    concerns: mine?.concerns || "",
    notes: mine?.notes || "",
  });
  const [saving, setSaving] = useState(false);
  const ready = form.rating >= 1 && form.recommendation;

  const save = async () => {
    if (!ready) return;
    setSaving(true);
    try {
      const updated = await submitInterviewFeedback(interview.id, form);
      setToast(tr(lang, "Đã lưu phản hồi", "Feedback saved"));
      onSaved(updated);
    } catch (e) {
      setToast(e.message || tr(lang, "Không lưu được phản hồi", "Could not save feedback"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-3 space-y-3 rounded-xl border border-purple-200 bg-purple-50/40 p-4">
      <div>
        <span className="mb-1.5 block text-[11px] font-bold text-ink">{tr(lang, "Đánh giá chung", "Overall rating")} *</span>
        <div className="flex gap-1" role="radiogroup">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={form.rating === n}
              aria-label={`${n}/5`}
              onClick={() => setForm({ ...form, rating: n })}
              className={`text-xl leading-none transition-transform hover:scale-110 ${n <= form.rating ? "text-amber-400" : "text-line"}`}
            >
              ★
            </button>
          ))}
        </div>
      </div>
      <div>
        <span className="mb-1.5 block text-[11px] font-bold text-ink">{tr(lang, "Đề xuất", "Recommendation")} *</span>
        <div className="flex flex-wrap gap-1.5">
          {RECOMMENDATIONS.map((r) => (
            <button
              key={r.value}
              type="button"
              onClick={() => setForm({ ...form, recommendation: r.value })}
              className={`rounded-full border px-3 py-1 text-[11px] font-bold transition-all ${
                form.recommendation === r.value ? r.cls : "border-line bg-card text-muted hover:text-ink"
              }`}
            >
              {tr(lang, r.vi, r.en)}
            </button>
          ))}
        </div>
      </div>
      {[
        ["strengths", "Điểm mạnh", "Strengths"],
        ["concerns", "Điểm cần lưu ý", "Concerns"],
        ["notes", "Ghi chú khác", "Other notes"],
      ].map(([key, vi, en]) => (
        <label key={key} className="block">
          <span className="mb-1 block text-[11px] font-bold text-ink">{tr(lang, vi, en)}</span>
          <textarea
            rows={2}
            maxLength={4000}
            value={form[key]}
            onChange={(e) => setForm({ ...form, [key]: e.target.value })}
            className="w-full rounded-lg border border-line bg-card p-2.5 text-xs text-ink focus:border-brand focus:outline-none"
          />
        </label>
      ))}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel} disabled={saving}>
          {tr(lang, "Hủy", "Cancel")}
        </Button>
        <Button variant="primary" size="sm" onClick={save} disabled={!ready || saving}>
          {saving ? tr(lang, "Đang lưu…", "Saving…") : tr(lang, "Gửi phản hồi", "Submit feedback")}
        </Button>
      </div>
    </div>
  );
}

function InterviewCard({ lang, iv, manage, onChanged, setToast }) {
  const [giving, setGiving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(iv.status);
  const statusMeta = STATUS_LABEL[iv.status] || STATUS_LABEL.scheduled;
  const started = new Date(iv.scheduled_at).getTime() <= Date.now();
  const canGive = iv.status !== "cancelled" && started && (iv.viewer_is_interviewer || manage);

  const act = async (action) => {
    setBusy(true);
    setStatus(action);
    try {
      onChanged(await updateInterview(iv.id, { action }));
    } catch (e) {
      setToast(e.message || tr(lang, "Không cập nhật được buổi phỏng vấn", "Could not update the interview"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`rounded-2xl border bg-card p-5 shadow-xs ${iv.is_feedback_overdue ? "border-rose-300" : "border-line"}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-black text-ink">{iv.round_name}</p>
          <p className="mt-0.5 text-xs text-muted">
            {formatDateTime(iv.scheduled_at, lang)} · {iv.duration_min} {tr(lang, "phút", "min")} ·{" "}
            {tr(lang, ...(MODE_LABEL[iv.mode] || MODE_LABEL.video))}
          </p>
          {iv.location_or_link && (
            <p className="mt-0.5 break-all text-xs text-muted">
              {/^https?:\/\//.test(iv.location_or_link) ? (
                <a href={iv.location_or_link} target="_blank" rel="noopener noreferrer" className="text-brand hover:underline">
                  {iv.location_or_link}
                </a>
              ) : (
                iv.location_or_link
              )}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {iv.is_feedback_overdue && (
            <span className="rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700">
              {tr(lang, "Quá hạn phản hồi", "Feedback overdue")}
            </span>
          )}
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusMeta[2]}`}>
            {tr(lang, statusMeta[0], statusMeta[1])}
          </span>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {iv.interviewers.map((p) => (
          <span
            key={p.id}
            className="inline-flex items-center gap-1 rounded-full border border-line bg-sunken/50 px-2.5 py-0.5 text-[11px] text-ink"
            title={p.is_team_member ? "" : tr(lang, "Người bên ngoài, không cần phản hồi", "Outside interviewer, no feedback needed")}
          >
            {p.is_team_member && (p.has_submitted ? "✓" : "…")} {p.name}
          </span>
        ))}
        {!iv.interviewers.length && <span className="text-[11px] italic text-muted">{tr(lang, "Chưa chọn người phỏng vấn", "No interviewers")}</span>}
      </div>

      {iv.status !== "cancelled" && iv.pending_feedback_from.length > 0 && iv.feedback_due_at && (
        <p className={`mt-2 text-[11px] ${iv.is_feedback_overdue ? "font-bold text-rose-700" : "text-muted"}`}>
          {tr(lang, "Hạn phản hồi", "Feedback due")}: {formatDateTime(iv.feedback_due_at, lang)} ·{" "}
          {tr(lang, "Còn chờ", "Waiting on")}: {iv.pending_feedback_from.join(", ")}
        </p>
      )}

      {iv.feedback.length > 0 && (
        <div className="mt-3 space-y-2">
          {iv.feedback.map((f) => (
            <div key={f.id} className="rounded-xl border border-line bg-sunken/40 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-ink">{f.author_name}</span>
                <span className="text-amber-500">{"★".repeat(f.rating)}<span className="text-line">{"★".repeat(5 - f.rating)}</span></span>
              </div>
              <p className="mt-1 font-semibold text-ink">{recLabel(f.recommendation, lang)}</p>
              {f.strengths && <p className="mt-1 text-muted"><b className="text-ink">{tr(lang, "Điểm mạnh", "Strengths")}:</b> {f.strengths}</p>}
              {f.concerns && <p className="mt-1 text-muted"><b className="text-ink">{tr(lang, "Lưu ý", "Concerns")}:</b> {f.concerns}</p>}
              {f.notes && <p className="mt-1 text-muted">{f.notes}</p>}
              <p className="mt-1 text-[10px] text-muted">{formatDateTime(f.submitted_at, lang)}</p>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {manage && iv.status === "scheduled" && (
          <>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => act("cancel")}>
              {busy && status === "cancel" ? "…" : tr(lang, "Hủy buổi phỏng vấn", "Cancel interview")}
            </Button>
            {started && (
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => act("complete")}>
                {tr(lang, "Đánh dấu đã phỏng vấn", "Mark as done")}
              </Button>
            )}
          </>
        )}
        {manage && iv.status !== "scheduled" && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => act("reopen")}>
            {tr(lang, "Mở lại", "Reopen")}
          </Button>
        )}
        {canGive && !giving && (
          <Button variant="primary" size="sm" onClick={() => setGiving(true)}>
            {iv.viewer_has_submitted ? tr(lang, "Sửa phản hồi của tôi", "Edit my feedback") : tr(lang, "Gửi phản hồi", "Give feedback")}
          </Button>
        )}
      </div>
      {giving && (
        <FeedbackForm
          lang={lang}
          interview={iv}
          setToast={setToast}
          onCancel={() => setGiving(false)}
          onSaved={(updated) => {
            setGiving(false);
            onChanged(updated);
          }}
        />
      )}
    </div>
  );
}

export default function CandidateInterviewsPanel({ lang, candidateId, manage, onSchedule, setToast, onChanged }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      setItems(await listCandidateInterviews(candidateId));
    } catch (e) {
      setError(e.message || "Error");
      setItems([]);
    }
  }, [candidateId]);

  useEffect(() => {
    load();
  }, [load]);

  const replace = (updated) => {
    if (!updated) return load();
    setItems((prev) => (prev || []).map((x) => (x.id === updated.id ? updated : x)));
    if (onChanged) onChanged();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted">
          {tr(
            lang,
            "Người phỏng vấn trong đội cần gửi phản hồi trong 24 giờ sau buổi phỏng vấn.",
            "Team interviewers are asked to submit feedback within 24 hours of the interview."
          )}
        </p>
        {manage && onSchedule && (
          <Button variant="primary" size="sm" onClick={onSchedule}>
            <Icon name="calendar" size={13} /> {tr(lang, "Lên lịch phỏng vấn", "Schedule interview")}
          </Button>
        )}
      </div>
      {error && <p className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</p>}
      {items === null ? (
        <p className="p-6 text-center text-xs text-muted">{tr(lang, "Đang tải…", "Loading…")}</p>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-line bg-sunken/30 p-6 text-center text-xs text-muted">
          <Icon name="calendar" size={24} className="mx-auto mb-1.5 opacity-40" />
          <p>{tr(lang, "Chưa có buổi phỏng vấn nào.", "No interviews yet.")}</p>
        </div>
      ) : (
        items.map((iv) => <InterviewCard key={iv.id} lang={lang} iv={iv} manage={manage} onChanged={replace} setToast={setToast} />)
      )}
    </div>
  );
}
