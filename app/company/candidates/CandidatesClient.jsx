"use client";

import React, { useState, useEffect, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { downloadCsv, dateStamp } from "../../../lib/downloadCsv";
import { useLang, t } from "../../../utils/lang";
import Button from "../../../components/ds/Button";
import Icon from "../../../components/ds/Icon";
import Toast, { useToast } from "../../../components/ds/Toast";
import {
  getAuth,
  can,
  getSettings,
  getCandidate,
  setCandidateStage,
  bulkSetCandidateStage,
  undoCandidateStageStore,
  sendPendingCandidateNotificationsStore,
  scheduleCandidateInterview,
  fetchCandidatesPaginated,
  fetchStageCounts,
  listRejectionTemplates,
  exportCandidatesCsv,
  getAllConfiguredStages,
  saveConfiguredStages,
  resetPipelineStagesToDefault,
  advanceCandidateInterviewRound,
} from "../../../lib/companyStore";
import {
  FIXED_PIPELINE_STAGES,
  isStageOptionDisabled,
  SHORTLIST_PLUS,
  resolvePipelineConfig,
} from "./components/CandidatesConstants";
import CandidatesHeader from "./components/CandidatesHeader";
import CandidatesFilters from "./components/CandidatesFilters";
import CandidatesTableView from "./components/CandidatesTableView";
import CandidatesPipelineBoard from "./components/CandidatesPipelineBoard";
import CandidateDetailDrawer from "./components/CandidateDetailDrawer";
import CandidateDocViewerModal from "./components/CandidateDocViewerModal";
import CandidateResumeModal from "./components/CandidateResumeModal";
import CandidateBulkModal from "./components/CandidateBulkModal";
import CandidateRejectModal from "./components/CandidateRejectModal";
import CandidatesJobsOverview from "./components/CandidatesJobsOverview";
import PipelineStagesModal from "./components/PipelineStagesModal";
import CandidateScheduleModal from "./components/CandidateScheduleModal";

export { FIXED_PIPELINE_STAGES, PIPELINE_STAGES_CONFIG } from "./components/CandidatesConstants";

const UNDO_GRACE_MS = 5 * 60 * 1000;
const UNDO_STORAGE_KEY = "lv360_candidates_undo";
const FILTERS_STORAGE_PREFIX = "lv360_candidates_filters_";
const VALID_DRAWER_TABS = new Set(["profile", "resume", "ai", "interviews", "documents", "answers", "messages"]);

function readStoredUndo(expectedJobId = "") {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(UNDO_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.expiresAt || Number(parsed.expiresAt) <= Date.now()) {
      sessionStorage.removeItem(UNDO_STORAGE_KEY);
      return null;
    }
    if (expectedJobId && parsed.jobId && String(parsed.jobId) !== String(expectedJobId)) {
      return null;
    }
    return parsed;
  } catch (_) {
    return null;
  }
}

function writeStoredUndo(value) {
  if (typeof window === "undefined") return;
  try {
    if (!value) {
      sessionStorage.removeItem(UNDO_STORAGE_KEY);
    } else {
      sessionStorage.setItem(UNDO_STORAGE_KEY, JSON.stringify(value));
    }
  } catch (_) {}
}

function readStoredFilters(jobId) {
  if (typeof window === "undefined" || !jobId) return null;
  try {
    const raw = sessionStorage.getItem(`${FILTERS_STORAGE_PREFIX}${jobId}`);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeStoredFilters(jobId, state) {
  if (typeof window === "undefined" || !jobId) return;
  try {
    sessionStorage.setItem(`${FILTERS_STORAGE_PREFIX}${jobId}`, JSON.stringify(state));
  } catch (_) {}
}

function formatCountdown(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const secs = String(totalSec % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

export default function CandidatesClient() {
  const [lang] = useLang();
  const params = useSearchParams();
  const jobParam = params.get("job") || "";
  const viewParam = params.get("view");
  const candidateParam = params.get("candidate") || "";
  const tabParam = params.get("tab") || "profile";
  // OTH-FR-009: /company/candidates?stalled=1 opens with the "stalled only" filter (link from Overview)
  const stalledParam = params.get("stalled") === "1";

  // Core state
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [viewMode, setViewModeState] = useState(() => {
    if (viewParam === "pipeline" || viewParam === "table") return viewParam;
    if (typeof window !== "undefined") {
      try {
        const saved = sessionStorage.getItem("lv360_candidates_view_mode");
        if (saved === "pipeline" || saved === "table") return saved;
      } catch (_) {}
    }
    return "table";
  });
  const setViewMode = (mode) => {
    setViewModeState(mode);
    if (typeof window !== "undefined") {
      try {
        sessionStorage.setItem("lv360_candidates_view_mode", mode);
      } catch (_) {}
      const url = new URL(window.location.href);
      url.searchParams.set("view", mode);
      window.history.replaceState({}, "", url.toString());
    }
  };
  const [role, setRole] = useState("Viewer");

  // Selection & Active Filters
  const [jobFilter, setJobFilter] = useState(jobParam);
  const [jobs, setJobs] = useState([]);
  const [allCandidates, setAllCandidates] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [privacy, setPrivacy] = useState({
    contactVisibility: "always",
    maskEmail: false,
    maskPhone: false,
  });

  const [candidates, setCandidates] = useState([]);
  const [stageCounts, setStageCounts] = useState({
    Total: 0,
    Applied: 0,
    Screening: 0,
    "Phone Screening": 0,
    Shortlisted: 0,
    "Interview Scheduled": 0,
    "Offer Sent": 0,
    Hired: 0,
    "Post-Hire Tracking": 0,
    "On Hold": 0,
    Rejected: 0,
    Withdrawn: 0,
    shortlist_min: 5,
    shortlist_max: 10,
    stalled_threshold_days: 7,
  });

  const [stalledOnly, setStalledOnly] = useState(false);

  const [pagination, setPagination] = useState({
    total: 0,
    totalPages: 1,
    page: 1,
    pageSize: 25,
  });

  // Table & Board states (restored per job on client mount so SSR matches cleanly)
  const [activeStage, setActiveStage] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sortBy, setSortBy] = useState("date");
  const [minScoreFilter, setMinScoreFilter] = useState("0");
  const [expFilter, setExpFilter] = useState("all");
  const [pageSize, setPageSize] = useState("25");
  const [page, setPage] = useState(1);
  const [jumpPage, setJumpPage] = useState("");
  const [showFunnel, setShowFunnel] = useState(true);

  // Selections & Drawer state synced with URL so refresh keeps open candidate/tab
  const [selected, setSelected] = useState([]);
  const [selectAllMatching, setSelectAllMatching] = useState(false);
  const [openId, setOpenIdState] = useState(() => candidateParam || null);
  const [drawerTab, setDrawerTabState] = useState(() =>
    VALID_DRAWER_TABS.has(tabParam) ? tabParam : "profile"
  );
  const [noteDraft, setNoteDraft] = useState("");
  const [showAiExplain, setShowAiExplain] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  const setOpenId = useCallback((nextId) => {
    const cleanId = nextId ? String(nextId) : null;
    setOpenIdState(cleanId);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (cleanId) {
        url.searchParams.set("candidate", cleanId);
      } else {
        url.searchParams.delete("candidate");
        url.searchParams.delete("tab");
      }
      window.history.replaceState({}, "", url.toString());
    }
    if (!cleanId) {
      setDrawerTabState("profile");
    }
  }, []);

  const setDrawerTab = useCallback((nextTab) => {
    const safeTab = VALID_DRAWER_TABS.has(nextTab) ? nextTab : "profile";
    setDrawerTabState(safeTab);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (safeTab && safeTab !== "profile") {
        url.searchParams.set("tab", safeTab);
      } else {
        url.searchParams.delete("tab");
      }
      window.history.replaceState({}, "", url.toString());
    }
  }, []);

  // Undo safety window (restored on client mount with real 5-minute countdown)
  const [undo, setUndoState] = useState(null);
  const [undoRemainingMs, setUndoRemainingMs] = useState(0);
  const [undoBusy, setUndoBusy] = useState(false);

  const setUndo = useCallback((nextUndo) => {
    setUndoState(nextUndo);
    writeStoredUndo(nextUndo);
    setUndoRemainingMs(nextUndo?.expiresAt ? Math.max(0, Number(nextUndo.expiresAt) - Date.now()) : 0);
  }, []);

  // Modal states
  const [resumeCandidate, setResumeCandidate] = useState(null);
  const [resumeModalTab, setResumeModalTab] = useState("pdf");
  const [viewingDoc, setViewingDoc] = useState(null);
  const [docViewerZoom, setDocViewerZoom] = useState(100);
  const [confirmBulk, setConfirmBulk] = useState(null);
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectReason, setRejectReason] = useState({ templateId: "", note: "" });
  const [rejectDelayHours, setRejectDelayHours] = useState(0);
  const [toast, setToast] = useToast();

  // Stage Configuration & Interview Schedule States
  const [configuredStages, setConfiguredStages] = useState([]);
  const [showStagesModal, setShowStagesModal] = useState(false);
  const [scheduleCandidate, setScheduleCandidate] = useState(null);
  const [scheduleData, setScheduleData] = useState({
    round: "Round 1 - Initial Screening / Technical",
    roundNumber: 1,
    mode: "video",
    durationMin: 45,
    date: "",
    time: "10:00",
    location: "",
    meetingLink: "",
    interviewerEmails: [],
    interviewerName: "",
    interviewerRole: "",
    notes: "",
  });

  const manage = can(role, "candidates.manage");
  const isAdmin = can(role, "settings.manage");
  const activeJob = jobs.find((j) => String(j.id) === String(jobFilter)) || null;
  const open = openId
    ? candidates.find((c) => String(c.id) === String(openId)) || getCandidate(openId)
    : null;

  // Persist filters & pagination across page refresh once hydrated
  useEffect(() => {
    if (!ready || !jobFilter) return;
    writeStoredFilters(jobFilter, {
      activeStage,
      searchQuery,
      minScoreFilter,
      expFilter,
      stalledOnly,
      sortBy,
      page,
      pageSize,
    });
  }, [ready, jobFilter, activeStage, searchQuery, minScoreFilter, expFilter, stalledOnly, sortBy, page, pageSize]);

  // Live 5-minute countdown timer for active Undo safety banner
  useEffect(() => {
    if (!undo?.expiresAt) {
      setUndoRemainingMs(0);
      return;
    }
    const tick = () => {
      const rem = Number(undo.expiresAt) - Date.now();
      if (rem <= 0) {
        setUndo(null);
      } else {
        setUndoRemainingMs(rem);
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [undo, setUndo]);

  // Search debounce (preserve restored page on mount; only reset page on active query edit)
  useEffect(() => {
    if (searchQuery === debouncedSearch) return;
    const handler = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setPage(1);
    }, 280);
    return () => clearTimeout(handler);
  }, [searchQuery, debouncedSearch]);

  // Initial setup: Jobs, Auth, Privacy, Stages (keep ?job=... across cold refresh while backend syncs)
  useEffect(() => {
    setRole(getAuth()?.role || "Company Admin");
    setPrivacy(getSettings()?.privacy || {});
    setTemplates(listRejectionTemplates());
    setConfiguredStages(getAllConfiguredStages());

    const savedFilters = readStoredFilters(jobParam);
    if (savedFilters) {
      setActiveStage(savedFilters.activeStage || "All");
      setSearchQuery(savedFilters.searchQuery || "");
      setDebouncedSearch(savedFilters.searchQuery || "");
      setSortBy(savedFilters.sortBy || "date");
      setMinScoreFilter(savedFilters.minScoreFilter || "0");
      setExpFilter(savedFilters.expFilter || "all");
      setStalledOnly(Boolean(savedFilters.stalledOnly));
      setPageSize(savedFilters.pageSize || "25");
      setPage(Number(savedFilters.page) || 1);
    }
    if (stalledParam) setStalledOnly(true);
    const storedUndo = readStoredUndo(jobParam);
    if (storedUndo) {
      setUndoState(storedUndo);
      setUndoRemainingMs(Math.max(0, Number(storedUndo.expiresAt) - Date.now()));
    }

    import("../../../lib/companyStore").then(({ getStore, syncCompanyWithBackend }) => {
      const store = getStore();
      const storeJobs = store?.jobs || [];
      const storeCandidates = store?.candidates || [];
      setJobs(storeJobs);
      setAllCandidates(storeCandidates);
      setConfiguredStages(getAllConfiguredStages());

      if (jobParam) {
        setJobFilter(jobParam);
      } else {
        setJobFilter("");
      }
      setReady(true);

      syncCompanyWithBackend(true).then(() => {
        const updated = getStore();
        const syncedJobs = updated?.jobs || [];
        setJobs(syncedJobs);
        setAllCandidates(updated?.candidates || []);
        setConfiguredStages(getAllConfiguredStages());
        if (jobParam && syncedJobs.length > 0 && !syncedJobs.some((j) => String(j.id) === String(jobParam))) {
          setJobFilter("");
        }
      }).catch(console.warn);
    });
  }, [jobParam]);

  const pipelineStages = resolvePipelineConfig(configuredStages);

  // Load paginated data
  const loadData = useCallback(async () => {
    if (!jobFilter) {
      setCandidates([]);
      setPagination({ total: 0, totalPages: 1, page: 1, pageSize: Number(pageSize) });
      return;
    }

    setLoading(true);
    try {
      let minExp = null;
      let maxExp = null;
      if (expFilter === "entry") {
        minExp = 0;
        maxExp = 2;
      } else if (expFilter === "mid") {
        minExp = 3;
        maxExp = 5;
      } else if (expFilter === "senior") {
        minExp = 6;
      }

      const countsPromise = fetchStageCounts(jobFilter);
      const candidatesPromise = fetchCandidatesPaginated({
        jobId: jobFilter,
        stage: activeStage === "All" ? null : activeStage,
        search: debouncedSearch || null,
        sortBy,
        minScore: minScoreFilter !== "0" ? Number(minScoreFilter) : null,
        minExperience: minExp,
        maxExperience: maxExp,
        stalledOnly,
        page,
        pageSize: Number(pageSize),
      });

      const [counts, candRes] = await Promise.all([countsPromise, candidatesPromise]);
      setStageCounts(counts);
      setCandidates(candRes.candidates);
      setPagination(candRes.pagination);
    } catch (err) {
      console.error("Failed to load candidates:", err);
    } finally {
      setLoading(false);
    }
  }, [jobFilter, activeStage, debouncedSearch, sortBy, minScoreFilter, expFilter, stalledOnly, page, pageSize]);

  useEffect(() => {
    if (ready && jobFilter) {
      loadData();
    }
  }, [ready, jobFilter, loadData]);

  // Handlers
  const handleJobChange = (newJobId) => {
    setJobFilter(newJobId);
    const saved = readStoredFilters(newJobId);
    setActiveStage(saved?.activeStage || "All");
    setSearchQuery(saved?.searchQuery || "");
    setDebouncedSearch(saved?.searchQuery || "");
    setSortBy(saved?.sortBy || "date");
    setMinScoreFilter(saved?.minScoreFilter || "0");
    setExpFilter(saved?.expFilter || "all");
    setStalledOnly(Boolean(saved?.stalledOnly));
    setPageSize(saved?.pageSize || "25");
    setPage(Number(saved?.page) || 1);
    setSelected([]);
    setSelectAllMatching(false);
    setOpenId(null);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (newJobId) {
        url.searchParams.set("job", newJobId);
      } else {
        url.searchParams.delete("job");
      }
      url.searchParams.delete("candidate");
      url.searchParams.delete("tab");
      window.history.pushState({}, "", url.toString());
    }
  };

  const getNextStage = (curr) => {
    const order = (pipelineStages || []).map((s) => s.id).filter((s) => s !== "Rejected");
    const idx = order.indexOf(curr);
    return idx >= 0 && idx < order.length - 1 ? order[idx + 1] : null;
  };

  const handleSaveStages = async (newStages, renameMapping) => {
    try {
      await saveConfiguredStages(newStages, renameMapping);
      setConfiguredStages(getAllConfiguredStages());
      setToast(t(lang, "Stage updated successfully"));
      if (jobFilter) {
        loadData();
      }
    } catch (e) {
      setToast(e.message || "Failed to save stages");
    }
  };

  const handleResetStages = async () => {
    try {
      const res = await resetPipelineStagesToDefault();
      setConfiguredStages(res);
      setToast(t(lang, "Pipeline stages restored to default"));
      if (jobFilter) {
        loadData();
      }
    } catch (e) {
      setToast(e.message || "Failed to reset stages");
    }
  };

  const handleAdvanceRound = async (candidateId) => {
    try {
      await advanceCandidateInterviewRound(candidateId);
      setToast(t(lang, "Candidate advanced to next interview round"));
      loadData();
    } catch (e) {
      setToast(e.message || "Failed to advance interview round");
    }
  };

  const handleOpenScheduleModal = (candidate) => {
    const currentRoundNum = candidate?.interview?.roundNumber || (candidate?.interview?.round?.includes("2") ? 2 : (candidate?.interview?.round?.includes("3") ? 3 : 1));
    const roundTitles = {
      1: "Round 1 - Initial Screening / Technical",
      2: "Round 2 - Panel / Deep Dive",
      3: "Round 3 - Culture Fit / Final",
    };
    setScheduleData({
      round: candidate?.interview?.roundName || candidate?.interview?.round || roundTitles[currentRoundNum] || "Round 1",
      roundNumber: currentRoundNum,
      mode: candidate?.interview?.mode === "on-site" ? "onsite" : candidate?.interview?.mode || "video",
      durationMin: 45,
      date: "",
      time: "10:00",
      location: "",
      meetingLink: "",
      interviewerEmails: [],
      interviewerName: "",
      interviewerRole: "",
      notes: "",
    });
    setScheduleCandidate(candidate);
  };

  const handleScheduleSubmit = async (e) => {
    e.preventDefault();
    if (!scheduleCandidate) return;
    try {
      await scheduleCandidateInterview(scheduleCandidate.id, scheduleData);
      setScheduleCandidate(null);
      setToast(t(lang, "Interview scheduled successfully"));
      loadData();
    } catch (err) {
      setToast(err.message || "Failed to schedule interview");
    }
  };

  const handleMoveStage = async (id, stage, prevStage, explicitReason = null) => {
    const candidate = candidates.find((c) => String(c.id) === String(id)) || getCandidate(id);
    const sourceStage = prevStage || candidate?.stage;

    if (sourceStage && isStageOptionDisabled(sourceStage, stage)) {
      setToast(t(lang, "Cannot revert to an earlier stage once Offer Sent is reached"));
      return;
    }

    if (stage === "Rejected" && !explicitReason) {
      const rejTemplates = templates.filter((t) => (t.category || "rejection") === "rejection");
      const defTpl = rejTemplates.find((t) => t.isDefault) || rejTemplates[0];
      setRejectReason({ templateId: defTpl?.id || "RT-1", note: "" });
      setRejectTarget({ id, prevStage: sourceStage, candidate });
      return;
    }

    // Set 5-minute Undo Window per EMP-FR-019b & delay candidate stage message dispatch
    if (sourceStage && sourceStage !== stage) {
      const now = Date.now();
      setUndo({
        single: true,
        id,
        name: candidate?.name || t(lang, "Candidate"),
        prev: sourceStage,
        stage,
        jobId: jobFilter,
        createdAt: now,
        expiresAt: now + UNDO_GRACE_MS,
      });
    }

    const isRejection = stage === "Rejected";
    const rejTemplates = templates.filter((t) => (t.category || "rejection") === "rejection");
    const defTpl = rejTemplates.find((t) => t.isDefault) || rejTemplates[0];
    const rejectionTemplateId = defTpl ? defTpl.id : "RT-1";
    const reasonPayload = isRejection ? (explicitReason || { templateId: rejectionTemplateId, note: "" }) : undefined;
    const explicitDelayHours = Number(reasonPayload?.delayHours || 0);
    const delaySeconds = explicitDelayHours > 0 ? 0 : Math.floor(UNDO_GRACE_MS / 1000);

    // Optimistic candidate & counts update
    setCandidates((prev) =>
      prev.map((c) =>
        String(c.id) === String(id)
          ? {
            ...c,
            stage,
            ...(isRejection
              ? {
                rejectionTemplateId,
                rejectedAt: new Date().toISOString().slice(0, 10),
              }
              : {}),
          }
          : c
      )
    );
    setStageCounts((prev) => {
      const next = { ...prev };
      if (sourceStage && next[sourceStage] && next[sourceStage] > 0) next[sourceStage]--;
      if (next[stage] !== undefined) next[stage]++;
      return next;
    });

    try {
      await setCandidateStage(id, stage, reasonPayload, {
        delayHours: explicitDelayHours,
        delaySeconds,
      });
      const timingNote = explicitDelayHours > 0
        ? ` · ${t(lang, `Notification scheduled (${explicitDelayHours}h delay)`)}`
        : ` · ${t(lang, "Candidate notification queued (5m revert window)")}`;
      setToast(`${t(lang, "Moved to")} ${t(lang, stage)}${timingNote}`);
    } catch (err) {
      console.warn("Failed to set candidate stage:", err);
      if (sourceStage) {
        setCandidates((prev) =>
          prev.map((c) => (String(c.id) === String(id) ? { ...c, stage: sourceStage } : c))
        );
      }
      setUndo(null);
      setToast(err?.message || t(lang, "Failed to move stage"));
    } finally {
      loadData();
    }
  };

  const confirmReject = async (customPayload = null) => {
    if (!rejectTarget) return;
    const { id, prevStage } = rejectTarget;
    const payload = customPayload || {
      templateId: rejectReason.templateId,
      lang: rejectReason.lang,
      note: rejectReason.note || "",
      delayHours: rejectDelayHours,
    };
    setRejectTarget(null);
    await handleMoveStage(id, "Rejected", prevStage, payload);
  };

  const handleRating = async (id, rating) => {
    setCandidates((prev) =>
      prev.map((c) =>
        String(c.id) === String(id) ? { ...c, rating, matchScore: rating * 20 } : c
      )
    );
    try {
      const { updateCandidateRating } = await import("../../../lib/api/companyApi");
      await updateCandidateRating(id, rating);
    } catch (_) { }
    setToast(t(lang, "Rating updated"));
  };

  const runBulk = async (stage, reason) => {
    const prev = {};
    selected.forEach((id) => {
      const c = candidates.find((x) => String(x.id) === String(id));
      if (c) prev[id] = c.stage;
    });

    const targetIds = selectAllMatching ? candidates.map((c) => c.id) : selected;

    // Optimistic candidates update
    setCandidates((prevCands) =>
      prevCands.map((c) => (targetIds.includes(c.id) ? { ...c, stage } : c))
    );

    const now = Date.now();
    setUndo({
      ids: [...targetIds],
      prev,
      stage,
      jobId: jobFilter,
      createdAt: now,
      expiresAt: now + UNDO_GRACE_MS,
    });
    setSelected([]);
    setSelectAllMatching(false);
    setConfirmBulk(null);

    try {
      await bulkSetCandidateStage(targetIds, stage, reason, {
        delaySeconds: Math.floor(UNDO_GRACE_MS / 1000),
      });
      setToast(
        `${targetIds.length} ${t(lang, "candidates moved to")} ${t(lang, stage)} · ${t(lang, "Notifications queued (5m revert window)")}`
      );
    } catch (err) {
      console.warn("Bulk update notice:", err);
      setToast(`${targetIds.length} ${t(lang, "candidates moved to")} ${t(lang, stage)}`);
    } finally {
      loadData();
    }
  };

  const doUndo = async () => {
    if (!undo || undoBusy) return;
    setUndoBusy(true);
    try {
      const undoItems = undo.single && undo.id && undo.prev
        ? [{ id: undo.id, prevStage: undo.prev }]
        : Object.entries(undo.prev || {}).map(([id, prevStage]) => ({ id, prevStage }));

      if (undoItems.length > 0) {
        await undoCandidateStageStore(undoItems);
        setToast(
          undo.single
            ? t(lang, "Stage movement reverted and queued message cancelled")
            : t(lang, "Bulk action reverted and queued messages cancelled")
        );
      }
      setUndo(null);
      await loadData();
    } catch (e) {
      console.warn("Undo failed:", e);
      setToast(e?.message || t(lang, "Failed to revert stage movement"));
    } finally {
      setUndoBusy(false);
    }
  };

  const handleSendPendingNow = async () => {
    if (!undo || undoBusy) return;
    setUndoBusy(true);
    try {
      const targetIds = undo.single && undo.id ? [undo.id] : (undo.ids || Object.keys(undo.prev || {}));
      await sendPendingCandidateNotificationsStore(targetIds);
      setUndo(null);
      setToast(t(lang, "Candidate notification dispatched immediately"));
    } catch (e) {
      console.warn("Send pending notifications failed:", e);
      setToast(e?.message || t(lang, "Failed to dispatch pending notification"));
    } finally {
      setUndoBusy(false);
    }
  };

  const handleExportCsv = async () => {
    if (!jobFilter) return;
    setIsExporting(true);
    try {
      const csv = await exportCandidatesCsv({
        jobId: jobFilter,
        stage: activeStage === "All" ? null : activeStage,
        search: debouncedSearch || null,
        minScore: minScoreFilter !== "0" ? Number(minScoreFilter) : null,
        sortBy,
      });
      if (typeof csv !== "string" || !csv.trim()) throw new Error("Empty export");
      downloadCsv(csv, `candidates-job-${jobFilter}-${dateStamp()}.csv`);
      setToast(t(lang, "Exported candidates to CSV successfully"));
    } catch (err) {
      console.warn("Failed to export candidates:", err);
      setToast(t(lang, "Failed to export candidates"));
    } finally {
      setIsExporting(false);
    }
  };

  const handleJumpPage = () => {
    const p = parseInt(jumpPage, 10);
    if (!isNaN(p) && p >= 1 && p <= pagination.totalPages) {
      setPage(p);
      setJumpPage("");
    }
  };

  const resetFilters = () => {
    setActiveStage("All");
    setSearchQuery("");
    setMinScoreFilter("0");
    setExpFilter("all");
    setStalledOnly(false);
    setSortBy("date");
    setPage(1);
  };

  const contactVisible = (candidate) => {
    if (!candidate) return false;
    if (privacy.contactVisibility === "never") return false;
    if (privacy.contactVisibility === "after_shortlist") {
      return SHORTLIST_PLUS.includes(candidate.stage);
    }
    return true;
  };

  const openResumeModal = (candidate, preferredTab = null) => {
    setResumeCandidate(candidate);
    setResumeModalTab(preferredTab || "pdf");
  };

  const templateTitle = (id) =>
    (templates.find((x) => String(x.id) === String(id)) || {}).title || "";

  return (
    <div className="space-y-4 max-w-[1600px] mx-auto p-4 md:p-6">
      {!jobFilter ? (
        <CandidatesJobsOverview
          jobs={jobs}
          allCandidates={allCandidates}
          onSelectJob={handleJobChange}
          lang={lang}
          t={t}
        />
      ) : (
        <>
          {/* ── Unified Single Job Applications Header ── */}
          <CandidatesHeader
            lang={lang}
            t={t}
            activeJob={activeJob}
            handleJobChange={handleJobChange}
            stageCounts={stageCounts}
            viewMode={viewMode}
            setViewMode={setViewMode}
            loading={loading}
            loadData={loadData}
            manage={manage}
            onOpenStagesModal={isAdmin ? () => setShowStagesModal(true) : null}
          />

          {/* ── Filters & Search Toolbar ── */}
          <CandidatesFilters
            lang={lang}
            t={t}
            activeStage={activeStage}
            setActiveStage={setActiveStage}
            setPage={setPage}
            stageCounts={stageCounts}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            minScoreFilter={minScoreFilter}
            setMinScoreFilter={setMinScoreFilter}
            expFilter={expFilter}
            setExpFilter={setExpFilter}
            sortBy={sortBy}
            setSortBy={setSortBy}
            candidatesCount={candidates.length}
            pageSize={pageSize}
            setPageSize={setPageSize}
            pagination={pagination}
            resetFilters={resetFilters}
            viewMode={viewMode}
            handleExportCsv={handleExportCsv}
            isExporting={isExporting}
            pipelineStages={pipelineStages}
            stalledOnly={stalledOnly}
            setStalledOnly={setStalledOnly}
          />

          {/* ── OTH-FR-005: Advisory Shortlist Size Guidance ── */}
          {(() => {
            const minRec = stageCounts.shortlist_min || 5;
            const maxRec = stageCounts.shortlist_max || 10;
            const shortlistedCnt = stageCounts.Shortlisted || 0;
            const isAboveRange = shortlistedCnt > maxRec;
            const inRange = shortlistedCnt >= minRec && shortlistedCnt <= maxRec;
            return (
              <div
                className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
                  isAboveRange
                    ? "border-amber-200 bg-amber-50/70 text-amber-900"
                    : inRange
                      ? "border-emerald-200 bg-emerald-50/70 text-emerald-900"
                      : "border-blue-100 bg-blue-50/60 text-blue-900"
                }`}
              >
                <div className="flex items-center gap-2">
                  <Icon name={inRange ? "check-circle" : "info"} size={15} className="shrink-0" />
                  <span>
                    <strong>
                      {lang === "VN" || lang === "VI" ? "Gợi ý danh sách rút gọn (Shortlist):" : "Recommended Shortlist Size:"}
                    </strong>{" "}
                    {minRec}–{maxRec} {lang === "VN" || lang === "VI" ? "ứng viên / vị trí (tham khảo)." : "candidates per position (advisory guidance)."}
                  </span>
                </div>
                <span className="font-bold">
                  {lang === "VN" || lang === "VI" ? "Hiện tại trong Shortlisted:" : "Currently Shortlisted:"}{" "}
                  <span className="rounded-md bg-white/80 px-2 py-0.5 border border-current/15">{shortlistedCnt}</span>
                </span>
              </div>
            );
          })()}

          {/* ── Undo Banner (5-minute safety window per EMP-FR-019b) ── */}
          {undo && undoRemainingMs > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 shadow-sm text-amber-900 animate-in fade-in slide-in-from-top-1 duration-200">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-amber-100 text-amber-700 shrink-0">
                  <Icon name="clock" size={16} />
                </span>
                <span className="text-xs sm:text-sm">
                  {undo.single ? (
                    <>
                      <strong>{undo.name}</strong> {t(lang, "moved to")}{" "}
                      <strong>{t(lang, undo.stage)}</strong>.{" "}
                    </>
                  ) : (
                    <>
                      <strong>{undo.ids?.length || 0}</strong>{" "}
                      {t(lang, "candidates moved to")}{" "}
                      <strong>{t(lang, undo.stage)}</strong>.{" "}
                    </>
                  )}
                  <span className="text-amber-800">
                    {t(lang, "Notification queued — you have")}{" "}
                    <strong className="font-mono">{formatCountdown(undoRemainingMs)}</strong>{" "}
                    {t(lang, "to revert before sending.")}
                  </span>
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={undoBusy}
                  onClick={handleSendPendingNow}
                  className="border-amber-300 font-semibold bg-white/80 text-amber-900 hover:bg-white"
                >
                  <Icon name="send" size={13} />
                  {t(lang, "Send Now")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={undoBusy}
                  onClick={doUndo}
                  className="border-amber-400 font-bold bg-white text-amber-950 hover:bg-amber-100"
                >
                  <Icon name="rotate-ccw" size={13} />
                  {undoBusy ? t(lang, "Processing...") : t(lang, "Undo Action")}
                </Button>
              </div>
            </div>
          )}

          {/* ── View Modes ── */}
          {viewMode === "table" && (
            <CandidatesTableView
              lang={lang}
              t={t}
              manage={manage}
              candidates={candidates}
              loading={loading}
              selected={selected}
              setSelected={setSelected}
              selectAllMatching={selectAllMatching}
              setSelectAllMatching={setSelectAllMatching}
              pagination={pagination}
              page={page}
              setPage={setPage}
              jumpPage={jumpPage}
              setJumpPage={setJumpPage}
              handleJumpPage={handleJumpPage}
              privacy={privacy}
              sortBy={sortBy}
              setSortBy={setSortBy}
              handleMoveStage={handleMoveStage}
              handleRating={handleRating}
              openResumeModal={openResumeModal}
              setOpenId={setOpenId}
              setNoteDraft={setNoteDraft}
              getNextStage={getNextStage}
              setConfirmBulk={setConfirmBulk}
              runBulk={runBulk}
              pipelineStages={pipelineStages}
            />
          )}

          {viewMode === "pipeline" && (
            <CandidatesPipelineBoard
              lang={lang}
              t={t}
              manage={manage}
              activeJob={activeJob}
              candidates={candidates}
              stageCounts={stageCounts}
              selected={selected}
              setSelected={setSelected}
              handleMoveStage={handleMoveStage}
              setOpenId={setOpenId}
              setNoteDraft={setNoteDraft}
              setShowAiExplain={setShowAiExplain}
              openResumeModal={openResumeModal}
              pipelineStages={pipelineStages}
              onOpenStagesModal={isAdmin ? () => setShowStagesModal(true) : null}
              onOpenScheduleModal={handleOpenScheduleModal}
              onAdvanceRound={handleAdvanceRound}
            />
          )}

        </>
      )}

      {/* ── Slide-over Candidate Profile Drawer ── */}
      <CandidateDetailDrawer
        lang={lang}
        t={t}
        open={open}
        setOpenId={setOpenId}
        activeTab={drawerTab}
        setActiveTab={setDrawerTab}
        manage={manage}
        activeJob={activeJob}
        privacy={privacy}
        contactVisible={contactVisible}
        showAiExplain={showAiExplain}
        setShowAiExplain={setShowAiExplain}
        getNextStage={getNextStage}
        handleMoveStage={handleMoveStage}
        openResumeModal={openResumeModal}
        setViewingDoc={setViewingDoc}
        templateTitle={templateTitle}
        noteDraft={noteDraft}
        setNoteDraft={setNoteDraft}
        loadData={loadData}
        setToast={setToast}
        canNotes={can(role, "candidates.notes")}
        onScheduleInterview={manage && open ? () => handleOpenScheduleModal(open) : undefined}
      />


      {/* ── Candidate Rejection Modal with Standardized Template (EMP-FR-025b) ── */}
      <CandidateRejectModal
        lang={lang}
        t={t}
        rejectTarget={rejectTarget}
        setRejectTarget={setRejectTarget}
        targetCand={rejectTarget?.candidate}
        templates={templates}
        rejectReason={rejectReason}
        setRejectReason={setRejectReason}
        rejectDelayHours={rejectDelayHours}
        setRejectDelayHours={setRejectDelayHours}
        confirmReject={confirmReject}
      />

      {/* ── Bulk Action Confirmation Modal ── */}
      <CandidateBulkModal
        lang={lang}
        t={t}
        confirmBulk={confirmBulk}
        setConfirmBulk={setConfirmBulk}
        selectAllMatching={selectAllMatching}
        selectedCount={selected.length}
        totalMatching={pagination.total || 0}
        templates={templates}
        runBulk={runBulk}
      />

      {/* ── Full Interactive Resume & CV Viewer Modal ── */}
      <CandidateResumeModal
        lang={lang}
        t={t}
        resumeCandidate={resumeCandidate}
        setResumeCandidate={setResumeCandidate}
        resumeModalTab={resumeModalTab}
        setResumeModalTab={setResumeModalTab}
        activeJob={activeJob}
      />

      {/* ── View-Only Verification Document Modal (Screen e11 / EMP-FR-026b & Vietnam PDPD) ── */}
      <CandidateDocViewerModal
        lang={lang}
        t={t}
        viewingDoc={viewingDoc}
        setViewingDoc={setViewingDoc}
        docViewerZoom={docViewerZoom}
        setDocViewerZoom={setDocViewerZoom}
        setToast={setToast}
      />

      {/* ── Stage Customization Modal (Company Admin) ── */}
      <PipelineStagesModal
        lang={lang}
        t={t}
        isOpen={showStagesModal}
        onClose={() => setShowStagesModal(false)}
        configuredStages={configuredStages}
        onSaveStages={handleSaveStages}
        onResetStages={handleResetStages}
      />

      {/* ── Interview Scheduling Modal (2-3 rounds) ── */}
      <CandidateScheduleModal
        lang={lang}
        t={t}
        scheduleCandidate={scheduleCandidate}
        setScheduleCandidate={setScheduleCandidate}
        activeJob={activeJob}
        scheduleData={scheduleData}
        setScheduleData={setScheduleData}
        handleScheduleSubmit={handleScheduleSubmit}
      />

      {/* Toast Notification */}
      <Toast msg={toast} />
    </div>
  );
}
