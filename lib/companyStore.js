// Company / Employer workspace store — backed by backend APIs with localStorage fallback.
import * as companyAuth from "./api/companyAuth";
import * as companyApi from "./api/companyApi";
import {
  getCompanyToken,
  setCompanyToken,
  removeCompanyToken,
  setCompanyRefreshToken,
  removeCompanyRefreshToken,
} from "./api/client";
export { getCompanyToken, setCompanyToken, removeCompanyToken };
import { AppStorage, STORAGE_CONFIG } from "./storage/index";
import {
  AVAILABLE_PERMISSIONS,
  CORE_COMPANY_ROLES,
  ROLES,
  ROLE_SUMMARY,
  can as evaluateCan,
  getCompanyRolesList,
  normalizeRole,
  getRoleBadgeStyle,
  getRoleDisplayName,
} from "./companyRoles";

export {
  AVAILABLE_PERMISSIONS,
  CORE_COMPANY_ROLES,
  ROLES,
  ROLE_SUMMARY,
  getCompanyRolesList,
  normalizeRole,
  getRoleBadgeStyle,
  getRoleDisplayName,
};

export function cleanResumeFileName(rawName) {
  if (!rawName || typeof rawName !== "string") return "resume.pdf";
  const name = rawName.split("/").pop().split("\\").pop();
  return (
    name
      .replace(/^[a-fA-F0-9]{32}_/, "")
      .replace(/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}_/, "")
      .replace(/^\d{10,14}_/, "")
      .trim() || "resume.pdf"
  );
}

/**
 * Resolves company logo URL properly:
 * - returns base64 data URLs as-is
 * - returns external http(s) URLs as-is
 * - normalizes relative /uploads paths to work with Next.js rewrites and direct serving
 */
export function resolveCompanyLogoUrl(logo) {
  if (!logo || typeof logo !== "string") return "";
  const trimmed = logo.trim();
  if (!trimmed) return "";
  if (
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://")
  ) {
    return trimmed;
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

const KEY = STORAGE_CONFIG.keys.COMPANY_STORE;

export const STATIC_PIPELINE_STAGES = [
  { id: "applied", label: "Applied", description: "New candidate applications", required: true, defaultEnabled: true, icon: "inbox", color: "blue" },
  { id: "screening", label: "Screening", description: "Initial resume and profile review", required: true, defaultEnabled: true, icon: "search", color: "amber" },
  { id: "phone_screening", label: "Phone Screening", description: "15-30 min pre-interview screen (Standard)", required: false, defaultEnabled: true, icon: "phone-call", color: "sky" },
  { id: "shortlisted", label: "Shortlisted", description: "Qualified candidates moved to hiring pool", required: true, defaultEnabled: true, icon: "star", color: "indigo" },
  { id: "interview_scheduled", label: "Interview Scheduled", description: "Technical and panel interview rounds (2-3 rounds)", required: true, defaultEnabled: true, icon: "calendar", color: "purple" },
  { id: "offer_sent", label: "Offer Sent", description: "Formal job offer issued to candidate", required: true, defaultEnabled: true, icon: "mail-check", color: "teal" },
  { id: "hired", label: "Hired", description: "Accepted offer and contract signed", required: true, defaultEnabled: true, icon: "badge-check", color: "emerald" },
  { id: "post_hire_tracking", label: "Post-Hire Tracking", description: "Probation and onboarding checkpoint tracking", required: false, defaultEnabled: true, icon: "user-check", color: "cyan" },
  { id: "on_hold", label: "On Hold", description: "Temporarily paused candidates (auto-expires per SLA)", required: false, defaultEnabled: true, icon: "pause-circle", color: "amber" },
  { id: "rejected", label: "Rejected", description: "Applications declined with structured feedback", required: true, defaultEnabled: true, icon: "x-circle", color: "rose" },
];

export const PIPELINE_STAGES = STATIC_PIPELINE_STAGES.map((s) => s.label);

export function getActiveCompanyId() {
  const token = getCompanyToken();
  if (token) {
    const claims = parseJwt(token);
    if (claims?.company_id) return String(claims.company_id);
  }
  const store = getStore();
  if (store?.auth?.companyId) return String(store.auth.companyId);
  if (store?.company?.id) return String(store.company.id);
  return "default";
}

function getTenantStagesKey(companyId) {
  return `lv360_pipeline_stages_${companyId || "default"}`;
}

export function getPipelineStages() {
  return getAllConfiguredStages()
    .filter((s) => s.enabled !== false)
    .map((s) => s.label);
}

export function getAllConfiguredStages() {
  const companyId = getActiveCompanyId();
  const store = getStore();
  const storeCompanyId = String(store?.auth?.companyId || store?.company?.id || "");

  // Only read store.settings.pipeline.stages if it matches the active company tenant
  if (
    (companyId === "default" || storeCompanyId === companyId) &&
    Array.isArray(store?.settings?.pipeline?.stages) &&
    store.settings.pipeline.stages.length > 0
  ) {
    return store.settings.pipeline.stages;
  }

  // Fallback to tenant-scoped storage key
  const tenantCached = AppStorage.get(getTenantStagesKey(companyId));
  if (Array.isArray(tenantCached) && tenantCached.length > 0) {
    return tenantCached;
  }

  return STATIC_PIPELINE_STAGES.map((s) => ({ ...s, enabled: s.defaultEnabled }));
}

export async function saveConfiguredStages(stages, renameMapping = {}) {
  const companyId = getActiveCompanyId();
  const store = getStore();
  store.settings = store.settings || {};
  store.settings.pipeline = store.settings.pipeline || {};
  store.settings.pipeline.stages = stages;

  AppStorage.set(getTenantStagesKey(companyId), stages);

  // If stages were renamed, safely migrate candidate stage references
  const migratedIdsByNewStage = {};
  if (renameMapping && Object.keys(renameMapping).length > 0) {
    store.candidates = (store.candidates || []).map((c) => {
      if (renameMapping[c.stage]) {
        const nextStage = renameMapping[c.stage];
        migratedIdsByNewStage[nextStage] = migratedIdsByNewStage[nextStage] || [];
        migratedIdsByNewStage[nextStage].push(c.id);
        return { ...c, stage: nextStage };
      }
      return c;
    });
  }

  write(store);
  lastSyncCompanyTime = 0;

  if (getCompanyToken()) {
    try {
      await companyApi.updateCompanyProfile({ settings: store.settings });
      for (const [newStage, ids] of Object.entries(migratedIdsByNewStage)) {
        if (ids.length > 0) {
          await bulkSetCandidateStage(ids, newStage).catch(() => {});
        }
      }
    } catch (e) {
      console.warn("Could not sync stage configuration to backend:", e.message);
      throw e;
    }
  }
  return stages;
}

export async function advanceCandidateInterviewRound(id) {
  const store = getStore();
  let updatedCandidate = null;
  store.candidates = (store.candidates || []).map((c) => {
    if (String(c.id) === String(id)) {
      const currentRoundNum = c.interview?.roundNumber || (c.interview?.round?.includes("2") ? 2 : (c.interview?.round?.includes("3") ? 3 : 1));
      const nextRoundNum = Math.min(3, currentRoundNum + 1);
      const roundNames = {
        1: "Round 1 - Initial Screening / Technical",
        2: "Round 2 - Panel / Deep Dive",
        3: "Round 3 - Culture Fit / Final",
      };
      const updatedInterview = {
        ...(c.interview || {}),
        roundNumber: nextRoundNum,
        round: `Round ${nextRoundNum}`,
        roundName: roundNames[nextRoundNum] || `Round ${nextRoundNum}`,
        updatedAt: new Date().toISOString(),
      };
      updatedCandidate = {
        ...c,
        stage: "Interview Scheduled",
        interview: updatedInterview,
      };
      return updatedCandidate;
    }
    return c;
  });
  write(store);
  return updatedCandidate;
}

export async function resetPipelineStagesToDefault() {
  const defaultStages = STATIC_PIPELINE_STAGES.map((s) => ({ ...s, enabled: s.defaultEnabled }));
  return saveConfiguredStages(defaultStages);
}

export function getContactVisibilityStage() {
  const store = getStore();
  return store?.settings?.pipeline?.contactVisibilityStage || "Screening";
}

export const JOB_STATUSES = ["Draft", "Published", "Paused", "Closed"];

export const MAX_TEAM_COUNT = 6;

export const PLANS = [
  {
    id: "Freemium",
    name: "Freemium",
    tier: "Freemium",
    enabled: true,
    isCurrentPhase: true,
    price: "0 VND",
    priceMonthly: "0 ₫",
    priceAnnual: "0 ₫",
    priceMonthlyRaw: 0,
    priceAnnualRaw: 0,
    postingLimit: 999,
    standardPostingLimit: 999,
    retentionMonths: 6,
    aiFeatures: false,
    seats: MAX_TEAM_COUNT,
    maxTeamCount: MAX_TEAM_COUNT,
    blurb: "Active Plan — Free Job Postings & Up to 6 Team Members",
    features: [
      "Up to 999 active job postings",
      "Up to 6 team member seats",
      "Candidate pipeline management & Direct Messages",
      "Verified company profile & showcase",
      "Standard email support",
    ],
  },
];

/**
 * Permission-level check: Verify whether a given role holds the requested permission key.
 * Evaluates dynamically against custom roles and core roles.
 */
export function can(role, action) {
  const store = getStore();
  const customRoles = store?.settings?.custom_roles || [];
  return evaluateCan(role, action, customRoles);
}

export function listCompanyRoles() {
  const store = getStore();
  const customRoles = store?.settings?.custom_roles || [];
  return getCompanyRolesList(customRoles);
}

export async function saveCustomRole(roleData) {
  const store = getStore();
  store.settings = store.settings || {};
  const customRoles = Array.isArray(store.settings.custom_roles) ? [...store.settings.custom_roles] : [];

  const existingIdx = customRoles.findIndex((r) => r.code === roleData.code);
  if (existingIdx >= 0) {
    customRoles[existingIdx] = roleData;
  } else {
    customRoles.push(roleData);
  }
  store.settings.custom_roles = customRoles;
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.createCustomRole(roleData);
    } catch (e) {
      console.warn("Could not sync custom role to backend:", e.message);
      throw e;
    }
  }
  return customRoles;
}

export const DEFAULT_EMAIL_TEMPLATES = [
  // --- REJECTION TEMPLATES (VIETNAMESE) ---
  {
    id: "RT-1-VI",
    code: "RT-1",
    category: "rejection",
    lang: "vi",
    title: "Hồ sơ chưa phù hợp yêu cầu",
    subject: "Cập nhật về hồ sơ ứng tuyển {{job_title}} tại {{company_name}}",
    body: `Kính gửi {{candidate_name}},

Cảm ơn bạn đã quan tâm và ứng tuyển vào vị trí {{job_title}} tại {{company_name}}.

Sau khi cân nhắc kỹ lưỡng hồ sơ và đối chiếu các yêu cầu hiện tại của vị trí, chúng tôi rất tiếc phải thông báo hiện tại công ty chưa thể chọn bạn đi tiếp trong quy trình tuyển dụng lần này.

Hồ sơ của bạn đã được lưu trữ an toàn trong hệ thống dữ liệu nhân tài của chúng tôi để ưu tiên liên hệ cho các cơ hội phù hợp hơn trong tương lai.

Chúc bạn luôn gặt hái nhiều thành công và may mắn trên con đường sự nghiệp!

Trân trọng,
Đội ngũ Tuyển dụng {{company_name}}`,
    isDefault: true,
  },
  {
    id: "RT-2-VI",
    code: "RT-2",
    category: "rejection",
    lang: "vi",
    title: "Vị trí đã tuyển dụng nội bộ",
    subject: "Thông báo về vị trí {{job_title}} tại {{company_name}}",
    body: `Kính gửi {{candidate_name}},

Cảm ơn bạn đã dành thời gian quý báu ứng tuyển vào vị trí {{job_title}} tại {{company_name}}.

Chúng tôi xin thông báo rằng vị trí tuyển dụng này đã được bổ nhiệm từ nguồn lực nội bộ của công ty.

Chúng tôi rất ấn tượng với năng lực chuyên môn cùng kinh nghiệm của bạn. Bộ phận Nhân sự sẽ chủ động kết nối lại với bạn ngay khi có các vị trí mới phù hợp với thế mạnh của bạn.

Chúc bạn nhiều thành công!

Trân trọng,
Phòng Nhân sự {{company_name}}`,
    isDefault: false,
  },
  {
    id: "RT-3-VI",
    code: "RT-3",
    category: "rejection",
    lang: "vi",
    title: "Đã chọn ứng viên có kinh nghiệm phù hợp hơn",
    subject: "Kết quả tuyển dụng vị trí {{job_title}} - {{company_name}}",
    body: `Kính gửi {{candidate_name}},

Cảm ơn bạn đã tham gia ứng tuyển và trao đổi về vị trí {{job_title}} tại {{company_name}}.

Chúng tôi đã nhận được nhiều hồ sơ chất lượng cao và sau các vòng đánh giá, hội đồng tuyển dụng đã quyết định lựa chọn ứng viên có kinh nghiệm chuyên sâu hơn trong lĩnh vực cụ thể của dự án lần này.

Chúng tôi rất trân trọng thời gian và sự chuẩn bị chu đáo của bạn. Rất mong sẽ có cơ hội hợp tác cùng bạn trong các dự án sắp tới.

Trân trọng,
Hội đồng Tuyển dụng {{company_name}}`,
    isDefault: false,
  },
  {
    id: "RT-4-VI",
    code: "RT-4",
    category: "rejection",
    lang: "vi",
    title: "Tạm dừng kế hoạch tuyển dụng vị trí này",
    subject: "Tạm dừng tuyển dụng vị trí {{job_title}} tại {{company_name}}",
    body: `Kính gửi {{candidate_name}},

Cảm ơn bạn đã quan tâm và nộp hồ sơ ứng tuyển vị trí {{job_title}} tại {{company_name}}.

Do có sự điều chỉnh trong kế hoạch kinh doanh và cơ cấu dự án, công ty chúng tôi tạm thời dừng kế hoạch tuyển dụng cho vị trí này trong giai đoạn hiện tại.

Hồ sơ của bạn vẫn được lưu giữ cẩn thận và chúng tôi sẽ kích hoạt lại liên hệ ngay khi dự án mở lại đợt tuyển mới. Cảm ơn sự thông cảm và đồng hành của bạn.

Trân trọng,
Đội ngũ Nhân sự {{company_name}}`,
    isDefault: false,
  },

  // --- REJECTION TEMPLATES (ENGLISH) ---
  {
    id: "RT-1-EN",
    code: "RT-1",
    category: "rejection",
    lang: "en",
    title: "Profile does not match requirements",
    subject: "Update on your application for {{job_title}} at {{company_name}}",
    body: `Dear {{candidate_name}},

Thank you for your interest and for taking the time to apply for the {{job_title}} position at {{company_name}}.

After carefully reviewing your qualifications against our current requirements, we regret to inform you that we are not moving forward with your candidacy at this time.

Your profile has been securely retained in our talent community so that we may reach out should future openings align with your experience.

We wish you all the best in your job search and professional journey.

Warm regards,
Talent Acquisition Team {{company_name}}`,
    isDefault: true,
  },
  {
    id: "RT-2-EN",
    code: "RT-2",
    category: "rejection",
    lang: "en",
    title: "Role filled internally",
    subject: "Application update for {{job_title}} at {{company_name}}",
    body: `Dear {{candidate_name}},

Thank you for applying for the {{job_title}} role at {{company_name}}.

We wanted to let you know that this opening has been filled internally by an existing team member.

We were genuinely impressed by your background and credentials. Our HR team will keep your details on hand and reach out as soon as matching opportunities become available.

Thank you again for your time and interest in our organization.

Best regards,
People Team {{company_name}}`,
    isDefault: false,
  },
  {
    id: "RT-3-EN",
    code: "RT-3",
    category: "rejection",
    lang: "en",
    title: "More experienced candidate selected",
    subject: "Update regarding your application for {{job_title}} - {{company_name}}",
    body: `Dear {{candidate_name}},

Thank you for your application and for engaging with us regarding the {{job_title}} opportunity at {{company_name}}.

We received a large number of high-caliber applications. Following thorough evaluations, our hiring committee has decided to proceed with a candidate whose experience more closely matches the specialized technical needs of this phase.

We sincerely value the effort and care you invested in applying and look forward to connecting on future openings.

Sincerely,
Hiring Committee {{company_name}}`,
    isDefault: false,
  },
  {
    id: "RT-4-EN",
    code: "RT-4",
    category: "rejection",
    lang: "en",
    title: "Position put on hold",
    subject: "Status of {{job_title}} hiring at {{company_name}}",
    body: `Dear {{candidate_name}},

Thank you for applying for the {{job_title}} position with {{company_name}}.

Due to strategic restructuring and updated business priorities, our team has decided to temporarily pause recruitment for this position.

Your information remains preserved in our talent database, and we will proactively notify you should hiring resume. We appreciate your patience and understanding.

Warm regards,
HR Department {{company_name}}`,
    isDefault: false,
  },

  // --- STAGE MOVEMENT TEMPLATES (VIETNAMESE) ---
  {
    id: "ST-1-VI",
    code: "ST-1",
    category: "screening",
    lang: "vi",
    title: "Thông báo hồ sơ chuyển sang vòng Sàng lọc",
    subject: "Cập nhật về hồ sơ ứng tuyển {{job_title}} tại {{company_name}}",
    body: `Kính gửi {{candidate_name}},

Hồ sơ ứng tuyển của bạn cho vị trí {{job_title}} tại {{company_name}} hiện đang được chuyển sang giai đoạn sàng lọc chi tiết (Screening).

Đội ngũ tuyển dụng đang đối chiếu hồ sơ và sẽ cập nhật kết quả sớm nhất tới bạn.

Trân trọng,
Phòng Tuyển dụng {{company_name}}`,
    isDefault: true,
  },
  {
    id: "SL-1-VI",
    code: "SL-1",
    category: "shortlist",
    lang: "vi",
    title: "Hồ sơ được chọn vào danh sách phỏng vấn (Shortlisted)",
    subject: "Hồ sơ của bạn đã được chọn vào danh sách phỏng vấn: {{job_title}} - {{company_name}}",
    body: `Kính gửi {{candidate_name}},

Hồ sơ ứng tuyển của bạn cho vị trí {{job_title}} tại {{company_name}} đã được đánh giá xuất sắc và được chọn vào danh sách phỏng vấn tiếp theo.

Bộ phận Tuyển dụng sẽ sớm liên hệ trực tiếp với bạn để thông báo lịch trình chi tiết.

Trân trọng,
Phòng Tuyển dụng {{company_name}}`,
    isDefault: true,
  },

  {
    id: "OT-1-VI",
    code: "OT-1",
    category: "offer",
    lang: "vi",
    title: "Thư mời nhận việc chính thức (Job Offer)",
    subject: "Thư mời nhận việc (Job Offer): {{job_title}} - {{company_name}}",
    body: `Kính gửi {{candidate_name}},

Thay mặt Ban Lãnh đạo {{company_name}}, chúng tôi vô cùng vui mừng gửi tới bạn Thư mời nhận việc (Job Offer) cho vị trí {{job_title}}.

Chi tiết về mức lương, chế độ đãi ngộ và ngày bắt đầu công việc đã được ghi nhận trong hệ thống.

Vui lòng xem xét và gửi phản hồi xác nhận trước ngày {{date}}.

Chào mừng bạn gia nhập đại gia đình {{company_name}}!

Trân trọng,
Ban Giám đốc {{company_name}}`,
    isDefault: true,
  },
  {
    id: "HT-1-VI",
    code: "HT-1",
    category: "hired",
    lang: "vi",
    title: "Chào mừng ứng viên chính thức trúng tuyển",
    subject: "Chào mừng bạn gia nhập {{company_name}}!",
    body: `Kính gửi {{candidate_name}},

Chúc mừng bạn đã trúng tuyển vị trí {{job_title}} tại {{company_name}}.

Chào mừng bạn trở thành một thành viên chính thức trong đội ngũ của chúng tôi! Bộ phận nhân sự sẽ liên hệ để hướng dẫn quy trình onboarding.

Trân trọng,
Ban Giám đốc & Phòng Nhân sự {{company_name}}`,
    isDefault: true,
  },

  // --- STAGE MOVEMENT TEMPLATES (ENGLISH) ---
  {
    id: "ST-1-EN",
    code: "ST-1",
    category: "screening",
    lang: "en",
    title: "Application moved to Screening",
    subject: "Application update for {{job_title}} at {{company_name}}",
    body: `Dear {{candidate_name}},

Your application for the {{job_title}} position at {{company_name}} has advanced to our detailed Screening stage.

Our hiring team is reviewing your qualifications and will be in touch shortly with next steps.

Best regards,
Talent Acquisition Team {{company_name}}`,
    isDefault: true,
  },
  {
    id: "SL-1-EN",
    code: "SL-1",
    category: "shortlist",
    lang: "en",
    title: "Candidate shortlisted for interviews",
    subject: "You have been shortlisted for {{job_title}} at {{company_name}}",
    body: `Dear {{candidate_name}},

We are pleased to inform you that your application for {{job_title}} at {{company_name}} has been shortlisted for the interview round.

Our recruiting team will contact you shortly to coordinate an interview schedule.

Warm regards,
Recruiting Team {{company_name}}`,
    isDefault: true,
  },

  {
    id: "OT-1-EN",
    code: "OT-1",
    category: "offer",
    lang: "en",
    title: "Formal Job Offer Letter",
    subject: "Job Offer: {{job_title}} at {{company_name}}",
    body: `Dear {{candidate_name}},

On behalf of the leadership team at {{company_name}}, we are thrilled to extend a formal Job Offer for the {{job_title}} role.

Details regarding your compensation package, benefits, and start date are prepared for your review.

Please review the offer and confirm your acceptance by {{date}}.

Welcome to the {{company_name}} team!

Warm regards,
Executive Management {{company_name}}`,
    isDefault: true,
  },
  {
    id: "HT-1-EN",
    code: "HT-1",
    category: "hired",
    lang: "en",
    title: "Official Welcome to New Hire",
    subject: "Welcome to {{company_name}}!",
    body: `Dear {{candidate_name}},

Congratulations on your official appointment to {{job_title}} at {{company_name}}!

We are excited to welcome you as a member of our team. Our People Operations team will reach out with your onboarding agenda.

Warmest regards,
Leadership & People Team {{company_name}}`,
    isDefault: true,
  },
];

export const DEFAULT_REJECTION_TEMPLATES = DEFAULT_EMAIL_TEMPLATES.filter((t) => t.category === "rejection");

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}
function daysAhead(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

function emptyStore() {
  return {
    initialized: false,
    auth: { loggedIn: false, name: "", email: "", role: "Company Admin", twoFactorPending: false },
    company: {
      name: "",
      legalName: "",
      regNumber: "",
      taxCode: "",
      industry: "",
      size: "",
      website: "",
      description: "",
      logo: "",
      coverImage: "",
      tagline: "",
      workplaceModel: "Hybrid",
      workingHours: "Monday – Friday (9:00 AM – 6:00 PM)",
      cultureValues: [
        { title: "Innovation & Impact", description: "Building scalable digital platforms that solve real problems." },
        { title: "People & Growth", description: "Continuous mentorship, career growth, and merit-based teamwork." },
        { title: "Integrity & Excellence", description: "Transparent communication and high delivery standards." }
      ],
      isPublic: true,
      featuredOnHomepage: true,
      address: "",
      city: "",
      country: "Vietnam",
      contactPerson: "",
      contactEmail: "",
      contactPhone: "",
      phone: "",
      email: "",
      foundedYear: "",
      linkedinUrl: "",
      facebookUrl: "",
      benefits: "",
      verified: false,
      emailVerified: false,
      approvalStatus: "pending",
      plan: "Freemium",
    },
    quota: { plan: "Freemium", used: 0 },
    jobs: [],
    candidates: [],
    team: [],
    invitations: [],
    notifications: [],
    settings: {
      notifications: { newApplications: true, interviewReminders: true, teamActivity: true, billing: true, marketing: false },
      security: { twoFactor: true },
      pipeline: { autoRejectEmail: true, delayRejectionEmail: false, rejectionDelayHours: 24, emailTemplates: DEFAULT_EMAIL_TEMPLATES, rejectionTemplates: DEFAULT_REJECTION_TEMPLATES },
      privacy: { contactVisibility: "always", maskEmail: false, maskPhone: false },
      retention: { candidateDataMonths: 12, autoPurge: false, purgeRejectedMonths: 6 },
    },
  };
}

function read() {
  try {
    const raw = typeof window !== "undefined" ? AppStorage.get(KEY) : null;
    return raw ? (typeof raw === "string" ? JSON.parse(raw) : raw) : null;
  } catch (e) {
    return null;
  }
}
function write(store) {
  try {
    if (typeof window !== "undefined") {
      AppStorage.set(KEY, store);
    }
  } catch (e) { }
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new Event("lv360-store"));
  } catch (e) { }
  return store;
}

function migrate(store) {
  if (!store) return store;
  const base = emptyStore();
  store.auth = { ...base.auth, ...store.auth };
  store.company = { ...base.company, ...store.company };
  store.settings = store.settings || {};
  store.settings.notifications = { ...base.settings.notifications, ...store.settings.notifications };
  store.settings.security = { ...base.settings.security, ...store.settings.security };
  store.settings.pipeline = { ...base.settings.pipeline, ...store.settings.pipeline };
  if (!store.settings.pipeline.emailTemplates || !store.settings.pipeline.emailTemplates.length) {
    store.settings.pipeline.emailTemplates = DEFAULT_EMAIL_TEMPLATES;
  }
  if (!store.settings.pipeline.rejectionTemplates || !store.settings.pipeline.rejectionTemplates.length) {
    store.settings.pipeline.rejectionTemplates = DEFAULT_REJECTION_TEMPLATES;
  }
  store.settings.privacy = { ...base.settings.privacy, ...store.settings.privacy };
  store.settings.retention = { ...base.settings.retention, ...store.settings.retention };
  return store;
}

export function getStore() {
  const existing = read();
  if (existing) return migrate(existing);
  return write(emptyStore());
}

// ---- seed -------------------------------------------------------------------



export function ensureSeeded() {
  const store = getStore();
  if (store.initialized) return store;

  store.initialized = true;
  store.auth = { loggedIn: false };
  store.company = {};
  store.quota = { plan: "Freemium", used: 0 };
  store.jobs = [];
  store.candidates = [];
  store.team = [];
  store.invitations = [];
  store.notifications = [];

  return write(store);
}

// ---- BACKEND SYNC -----------------------------------------------------------

let lastSyncCompanyTime = 0;
let syncCompanyInFlight = null;

export async function syncCompanyWithBackend(force = false) {
  const token = getCompanyToken();
  if (!token) return getStore();

  const now = Date.now();
  if (!force && now - lastSyncCompanyTime < 15000) {
    return getStore();
  }

  if (syncCompanyInFlight) {
    return syncCompanyInFlight;
  }

  syncCompanyInFlight = (async () => {
    const store = getStore();
    try {
      const [meRes, profileRes, dashRes, jobsRes, candRes, teamRes, notifRes] = await Promise.allSettled([
        companyAuth.getCompanyMe(),
        companyApi.getCompanyProfile(),
        companyApi.getCompanyDashboard(),
        companyApi.listCompanyJobs({ pageSize: 100 }),
        companyApi.listCompanyCandidates({ pageSize: 100 }),
        companyApi.getCompanyTeam(),
        companyApi.fetchCompanyNotifications(),
      ]);

      if (meRes.status === "fulfilled" && meRes.value) {
        const me = meRes.value?.data || meRes.value;
        if (me) {
          // If switching between different company tenants (or first sync), reset scoped data immediately
          if (!store.auth.companyId || (me.company_id && String(store.auth.companyId) !== String(me.company_id))) {
            if (store.auth.companyId && me.company_id && String(store.auth.companyId) !== String(me.company_id)) {
              store.jobs = [];
              store.candidates = [];
              store.team = [];
              store.invitations = [];
              store.settings = emptyStore().settings;
            }
          }

          const resolvedRole = getRoleDisplayName(me.role_code || me.role || store.auth.role);

          store.auth = {
            loggedIn: true,
            name: me.user_name || me.full_name || store.auth.name,
            email: me.user_email || me.email || store.auth.email,
            role: resolvedRole,
            companyId: me.company_id,
            twoFactorPending: false,
          };
          if (me.approval_status) {
            store.company.approvalStatus = me.approval_status.toLowerCase();
          }
        }
      }

      if (profileRes.status === "fulfilled" && profileRes.value) {
        const p = profileRes.value?.data || profileRes.value;
        if (p) {
          store.company = {
            id: p.id,
            name: p.company_name || p.name || "",
            legalName: p.legal_name || "",
            regNumber: p.tax_code || p.reg_number || p.legal_name || "",
            taxCode: p.tax_code || "",
            industry: p.industry || "",
            size: p.company_size || p.size || "",
            website: p.website || "",
            description: p.about || p.description || "",
            logo: p.logo_url || p.logo || "",
            coverImage: p.cover_image_url || "",
            address: p.address || "",
            city: p.city || "",
            country: p.country || "Vietnam",
            contactPerson: p.contact_person || store.auth.name || "",
            contactEmail: p.contact_email || p.email || store.auth.email || "",
            contactPhone: p.contact_phone || p.phone || "",
            phone: p.contact_phone || p.phone || "",
            email: p.contact_email || p.email || "",
            foundedYear: p.founded_year || "",
            linkedinUrl: p.linkedin_url || "",
            facebookUrl: p.facebook_url || "",
            benefits: p.benefits || "",
            tagline: p.tagline || (p.settings && p.settings.tagline) || store.company.tagline || "",
            workplaceModel: (p.settings && p.settings.workplace_model) || store.company.workplaceModel || "Hybrid",
            workingHours: (p.settings && p.settings.working_hours) || store.company.workingHours || "Monday – Friday (9:00 AM – 6:00 PM)",
            cultureValues: (p.settings && p.settings.culture_values) || store.company.cultureValues || [],
            isPublic: p.is_public !== undefined ? p.is_public : (p.isPublic !== undefined ? p.isPublic : (store.company.isPublic !== undefined ? store.company.isPublic : true)),
            featuredOnHomepage: p.is_featured !== undefined ? p.is_featured : (store.company.featuredOnHomepage !== undefined ? store.company.featuredOnHomepage : true),
            verified: p.verification_status === "verified" || !!p.verified,
            emailVerified: !!p.email_verified,
            approvalStatus: (p.verification_status || p.approval_status || "verified").toLowerCase(),
            plan: p.plan || "Freemium",
          };
          const baseSettings = emptyStore().settings;
          if (p.settings && typeof p.settings === "object") {
            const backendPipelineStages =
              Array.isArray(p.settings?.pipeline?.stages) && p.settings.pipeline.stages.length > 0
                ? p.settings.pipeline.stages
                : null;
            store.settings = {
              ...baseSettings,
              ...p.settings,
              notifications: { ...baseSettings.notifications, ...(p.settings.notifications || {}) },
              pipeline: {
                ...baseSettings.pipeline,
                ...(p.settings.pipeline || {}),
                stages: backendPipelineStages,
              },
              privacy: { ...baseSettings.privacy, ...(p.settings.privacy || {}) },
              retention: { ...baseSettings.retention, ...(p.settings.retention || {}) },
            };
            if (p.id && backendPipelineStages) {
              AppStorage.set(getTenantStagesKey(String(p.id)), backendPipelineStages);
            } else if (p.id && !backendPipelineStages) {
              AppStorage.remove(getTenantStagesKey(String(p.id)));
            }
          }
          if (p.quota) {
            store.quota = {
              plan: p.quota.plan || "Freemium",
              limit: p.quota.limit,
              used: p.quota.used || 0,
              remaining: p.quota.remaining,
            };
          }
        }
      }

      if (dashRes.status === "fulfilled" && dashRes.value) {
        const d = dashRes.value?.data || dashRes.value;
        if (d) {
          if (d.quota) {
            store.quota = d.quota;
          }
          if (d.metrics) {
            store.metrics = d.metrics;
          }
        }
      }

      const rawJobs = Array.isArray(jobsRes.value) ? jobsRes.value : (jobsRes.value?.data || []);
      if (jobsRes.status === "fulfilled" && Array.isArray(rawJobs)) {
        store.jobs = rawJobs.map((j) => ({
          id: j.id,
          title: j.title,
          department: j.department || "",
          type: j.type || j.job_type || "Full-time",
          location: j.location || j.city || "Vietnam",
          salary: j.salary || (j.salary_min && j.salary_max ? `${Math.round(j.salary_min / 1000000)}M – ${Math.round(j.salary_max / 1000000)}M VND` : "Negotiable"),
          salary_min: j.salary_min,
          salary_max: j.salary_max,
          salaryMin: j.salaryMin !== undefined && j.salaryMin !== null ? String(j.salaryMin) : (j.salary_min ? String(j.salary_min).split(".")[0] : ""),
          salaryMax: j.salaryMax !== undefined && j.salaryMax !== null ? String(j.salaryMax) : (j.salary_max ? String(j.salary_max).split(".")[0] : ""),
          negotiable: !!j.is_negotiable || !!j.negotiable,
          vacancies: j.vacancies !== undefined && j.vacancies !== null ? String(j.vacancies) : "1",
          education: j.education || "Bachelor's Degree",
          experience: j.experience || j.experience_level || "2+ years",
          deadline: j.deadline ? j.deadline.slice(0, 10) : (j.expires_at ? j.expires_at.slice(0, 10) : ""),
          status: j.status ? (j.status.charAt(0).toUpperCase() + j.status.slice(1).toLowerCase()) : "Draft",
          createdAt: j.created_at ? j.created_at.slice(0, 10) : "",
          applicantCount: j.applicant_count ?? (j.applications_count || 0),
          skills: Array.isArray(j.skills) ? j.skills : (typeof j.skills === "string" ? j.skills.split(",").map((s) => s.trim()).filter(Boolean) : (typeof j.required_skills === "string" ? j.required_skills.split(",").map((s) => s.trim()).filter(Boolean) : [])),
          documents: Array.isArray(j.documents) ? j.documents : (typeof j.documents === "string" && j.documents ? j.documents.split(",").map((s) => s.trim()).filter(Boolean) : ["CV / Resume"]),
          description: j.description || j.jd || "",
          aiGenerated: !!j.ai_generated,
        }));
      }

      const rawCands = Array.isArray(candRes.value) ? candRes.value : (candRes.value?.data || []);
      if (candRes.status === "fulfilled" && Array.isArray(rawCands)) {
        store.candidates = rawCands.map((c) => ({
          id: c.id,
          jobId: c.job_id,
          jobTitle: c.job_title || "",
          name: c.candidate_name || c.name || "Anonymous",
          email: c.candidate_email || c.email || "",
          phone: c.candidate_phone || c.phone || "",
          experienceYears: c.candidate_experience_years || c.experience_years || 0,
          educationLevel: c.education_level || "Bachelor's Degree",
          appliedDate: c.applied_date || (c.applied_at ? c.applied_at.slice(0, 10) : ""),
          stage: c.stage || (c.status ? (c.status.charAt(0).toUpperCase() + c.status.slice(1).toLowerCase()) : "Applied"),
          matchScore: c.rating ? Math.round(c.rating * 20) : (c.match_score || 80),
          resumeUrl: c.resume_url || c.resumeUrl || "",
          resume_url: c.resume_url || c.resumeUrl || "",
          resumeFileName: cleanResumeFileName(c.resume_file_name || c.resumeFileName || c.resume_name || c.resume_url || "Candidate_Resume.pdf"),
          // OTH-FR-007: the API returns authored notes (newest first) plus any earlier stage note
          notes: Array.isArray(c.notes) ? c.notes : (c.recruiter_notes ? [{ id: 1, text: c.recruiter_notes, author: "Recruiter", at: c.applied_at || "" }] : []),
          feedbackOverdueCount: Number(c.feedback_overdue_count || 0),
          answers: c.answers || null,
          questions: c.questions || null,
          coverLetter: c.cover_letter || c.coverLetter || "",
          hasAnswers: Boolean(c.answers && (typeof c.answers === "object" ? Object.keys(c.answers).length > 0 : true)),
          interview: c.interview || null,
          rejectionTemplateId: c.rejection_template_id,
          rejectionNote: c.rejection_note,
          rejectedAt: c.rejected_at,
        }));
      }

      const rawTeam = teamRes.value?.data || teamRes.value;
      if (teamRes.status === "fulfilled" && rawTeam) {
        if (Array.isArray(rawTeam.members)) {
          store.team = rawTeam.members.map((m) => {
            const role = getRoleDisplayName(m.role || "HR / Recruiter");
            const rawStatus = (m.status || "").toLowerCase();
            const status = rawStatus === "inactive" || rawStatus === "revoked" ? "Inactive" : "Active";

            return {
              id: m.id,
              name: m.name || m.full_name || "Team Member",
              email: m.email,
              role,
              role_code: normalizeRole(m.role || role),
              joinDate: m.joinDate || (m.created_at ? m.created_at.slice(0, 10) : daysAgo(30)),
              lastLogin: m.lastLogin || m.last_login || "Recently",
              status,
            };
          });
        }
        if (Array.isArray(rawTeam.invitations || rawTeam.invites)) {
          const rawInv = rawTeam.invitations || rawTeam.invites;
          store.invitations = rawInv.map((i) => ({
            id: i.id,
            email: i.email,
            role: getRoleDisplayName(i.role || "HR / Recruiter"),
            role_code: normalizeRole(i.role || "recruiter"),
            sentDate: i.sentDate || (i.sent_date ? i.sent_date.slice(0, 10) : daysAgo(1)),
            expiry: i.expiry ? i.expiry.slice(0, 10) : daysAhead(3),
            status: i.status || "Pending",
            message: i.message || "",
            inviteToken: i.inviteToken || i.invite_token,
            activationUrl: i.activationUrl || i.activation_url,
          }));
        }
      }

      if (notifRes.status === "fulfilled" && notifRes.value) {
        const rawNotifs = notifRes.value?.data || notifRes.value;
        if (Array.isArray(rawNotifs)) {
          const backendIds = new Set(rawNotifs.map((n) => String(n.id)));
          const localOnly = (store.notifications || []).filter((n) => !backendIds.has(String(n.id)));
          store.notifications = [...rawNotifs, ...localOnly];
        }
      }

      store.initialized = true;
      write(store);
      lastSyncCompanyTime = Date.now();
    } catch (err) {
      console.warn("Could not sync company store with backend:", err.message);
    } finally {
      syncCompanyInFlight = null;
    }

    return store;
  })();

  return syncCompanyInFlight;
}

if (typeof window !== "undefined") {
  setTimeout(() => {
    if (getCompanyToken()) {
      syncCompanyWithBackend();
    }
  }, 100);
}

// ---- AUTH ACTIONS -----------------------------------------------------------

export async function beginLogin(email, password) {
  if (email && password) {
    try {
      const res = await companyAuth.initiateCompanyLogin({ email, password });
      const payload = res?.data || res || {};
      const store = getStore();
      store.auth.email = email;
      write(store);

      // Non-admin users (HR / Recruiter, Viewer, Interviewer, etc.) do NOT require 2FA - direct login
      if (payload.requires_2fa === false || payload.status === "DIRECT_LOGIN" || payload.access_token) {
        if (payload.access_token) {
          setCompanyToken(payload.access_token);
        }
        if (payload.refresh_token) {
          setCompanyRefreshToken(payload.refresh_token);
        }
        const user = payload.user || {};
        const newStore = emptyStore();
        newStore.initialized = true;

        const rawRole = (user.role || (user.roles && user.roles[0]) || payload.role || "").toLowerCase();
        let normalizedRole = "HR / Recruiter";
        if (rawRole.includes("admin")) normalizedRole = "Company Admin";
        else if (rawRole.includes("view")) normalizedRole = "Viewer";
        else if (rawRole.includes("hr") || rawRole.includes("recruit")) normalizedRole = "HR / Recruiter";

        newStore.auth = {
          loggedIn: true,
          name: user.full_name || payload.user_name || "",
          email: user.email || payload.user_email || email,
          role: normalizedRole,
          companyId: user.company_id || payload.company_id,
          twoFactorPending: false,
        };
        if (user.company_name) {
          newStore.company.name = user.company_name;
        }
        const approvalStatus = payload.approval_status || user.approval_status;
        if (approvalStatus) {
          newStore.company.approvalStatus = approvalStatus.toLowerCase();
        }
        write(newStore);
        await syncCompanyWithBackend(true);
        return {
          ...payload,
          requires_2fa: false,
          direct: true,
          role: normalizedRole,
        };
      }

      return {
        ...res,
        ...payload,
        session_token: payload.session_token || res?.session_token,
        status: payload.status || res?.status || "2FA_REQUIRED",
        masked_email: payload.masked_email || res?.masked_email,
        message: payload.message || res?.message,
        requires_2fa: true,
        role: "Company Admin",
        dev_otp: payload.dev_otp || res?.dev_otp,
      };
    } catch (e) {
      // Offline fallback: check if team member in local store
      const store = getStore();
      const cleanEmail = email.trim().toLowerCase();
      const teamMember = (store.team || []).find((m) => (m.email || "").toLowerCase() === cleanEmail);
      if (teamMember) {
        const rawRole = (teamMember.role || "").toLowerCase();
        const isTeamAdmin = rawRole.includes("admin");
        if (!isTeamAdmin) {
          let normalizedRole = "HR / Recruiter";
          if (rawRole.includes("view")) normalizedRole = "Viewer";
          store.auth = {
            loggedIn: true,
            name: teamMember.name || "Team Member",
            email: teamMember.email,
            role: normalizedRole,
            companyId: store.company.id || 1,
            twoFactorPending: false,
          };
          write(store);
          return {
            requires_2fa: false,
            status: "DIRECT_LOGIN",
            role: normalizedRole,
            direct: true,
            user: store.auth,
          };
        }
      }

      // Propagate API errors (401, 403, 400, etc.) and invalid offline credentials
      throw e;
    }
  }

  const store = ensureSeeded();
  store.auth = { ...store.auth, loggedIn: false, twoFactorPending: true };
  return write(store).auth;
}

export async function resendLoginOtp(sessionToken, email) {
  if (sessionToken && sessionToken !== "mock_token") {
    try {
      const data = await companyAuth.resendCompanyOtp({ session_token: sessionToken, email });
      return data?.data || data || {};
    } catch (e) {
      console.warn("Failed to resend 2FA OTP via API:", e.message);
      throw e;
    }
  }
  return { status: "OTP_SENT" };
}

export async function completeLogin(sessionToken, code) {
  if (sessionToken && sessionToken !== "mock_token") {
    try {
      const data = await companyAuth.verifyCompanyOtp({ session_token: sessionToken, code });
      const respData = data?.data || data || {};
      const user = respData.user || {};

      // Wipe previous tenant's cached data on new login
      const store = emptyStore();
      store.initialized = true;
      const rawRole = (user.role || (user.roles && user.roles[0]) || respData.role || "Company Admin").toLowerCase();
      let normalizedRole = "Company Admin";
      if (rawRole.includes("view")) normalizedRole = "Viewer";
      else if (rawRole.includes("hr") || rawRole.includes("recruit")) normalizedRole = "HR / Recruiter";

      store.auth = {
        loggedIn: true,
        name: user.full_name || respData.user_name || "",
        email: user.email || respData.user_email || "",
        role: normalizedRole,
        companyId: user.company_id || respData.company_id,
        twoFactorPending: false,
      };
      if (user.company_name) {
        store.company.name = user.company_name;
      }
      const approvalStatus = respData.approval_status || user.approval_status;
      if (approvalStatus) {
        store.company.approvalStatus = approvalStatus.toLowerCase();
      }
      write(store);
      lastSyncCompanyTime = 0;
      syncCompanyInFlight = null;
      await syncCompanyWithBackend(true);
      return store.auth;
    } catch (err) {
      console.warn("Backend 2FA verification error:", err.message);
      throw err;
    }
  }

  // Fallback demo account
  const store = ensureSeeded();
  store.auth = { ...store.auth, loggedIn: true, twoFactorPending: false };
  return write(store).auth;
}

export async function directLoginCompany(email, password) {
  const data = await companyAuth.standardCompanyLogin({ email, password });
  const respData = data?.data || data || {};
  const user = respData.user || {};
  const store = emptyStore();
  store.initialized = true;
  store.auth = {
    loggedIn: true,
    name: user.full_name || respData.user_name || "",
    email: user.email || respData.user_email || email,
    role: (user.roles && user.roles[0]) || user.role || "company_admin",
    companyId: user.company_id || respData.company_id,
    twoFactorPending: false,
  };
  if (user.company_name) {
    store.company.name = user.company_name;
  }
  write(store);
  await syncCompanyWithBackend(true);
  return store.auth;
}

export function login() {
  const store = ensureSeeded();
  store.auth.loggedIn = true;
  return write(store);
}

export function logout() {
  lastSyncCompanyTime = 0;
  syncCompanyInFlight = null;
  removeCompanyToken();
  removeCompanyRefreshToken();
  AppStorage.remove(KEY);
  const store = emptyStore();
  return write(store);
}

export function isLoggedIn() {
  return !!(getStore().auth.loggedIn || getCompanyToken());
}

export function parseJwt(token) {
  try {
    if (!token) return null;
    const base64Url = token.split(".")[1];
    if (!base64Url) return null;
    const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split("")
        .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    return JSON.parse(jsonPayload);
  } catch (e) {
    return null;
  }
}

export function getAuth() {
  const store = getStore();
  let auth = store.initialized ? store.auth : ensureSeeded().auth;
  const token = getCompanyToken();
  if (token) {
    try {
      const payload = parseJwt(token);
      if (payload && payload.role) {
        const tokenRole = getRoleDisplayName(payload.role);
        if (auth.role !== tokenRole) {
          auth.role = tokenRole;
          store.auth.role = tokenRole;
          write(store);
        }
      }
    } catch (_) { }
  }
  return auth;
}

export function setRole(role) {
  // Deprecated: Role switching is disabled per security & RBAC guidelines.
  // Role is strictly determined by authentication token.
  return getStore().auth;
}

// ---- COMPANY / PLAN ---------------------------------------------------------

export function getCompany() {
  const store = getStore();
  if (!store.initialized) return ensureSeeded().company;
  return store.company;
}

export async function saveCompany(patch) {
  const store = getStore();
  store.company = { ...store.company, ...patch };
  write(store);

  if (getCompanyToken()) {
    try {
      const apiPayload = {
        ...patch,
        cover_image_url: patch.coverImage !== undefined ? patch.coverImage : patch.cover_image_url,
        is_public: patch.isPublic !== undefined ? patch.isPublic : patch.is_public,
        is_featured: patch.featuredOnHomepage !== undefined ? patch.featuredOnHomepage : patch.is_featured,
        settings: {
          ...(store.settings || {}),
          culture_values: patch.cultureValues !== undefined ? patch.cultureValues : store.company.cultureValues,
          workplace_model: patch.workplaceModel !== undefined ? patch.workplaceModel : store.company.workplaceModel,
          working_hours: patch.workingHours !== undefined ? patch.workingHours : store.company.workingHours,
          tagline: patch.tagline !== undefined ? patch.tagline : store.company.tagline,
          is_public: patch.isPublic !== undefined ? patch.isPublic : store.company.isPublic,
          is_featured: patch.featuredOnHomepage !== undefined ? patch.featuredOnHomepage : (store.company.featuredOnHomepage !== undefined ? store.company.featuredOnHomepage : true),
        },
      };
      const res = await companyApi.updateCompanyProfile(apiPayload);
      const data = res?.data || res;
      if (data && typeof data === "object") {
        if (data.logo_url || data.logo) {
          store.company.logo = data.logo_url || data.logo;
        }
        if (data.cover_image_url || data.coverImage) {
          store.company.coverImage = data.cover_image_url || data.coverImage;
        }
        if (data.company_name || data.name) {
          store.company.name = data.company_name || data.name;
        }
        write(store);
      }
    } catch (e) {
      throw e;
    }
  }
  return store.company;
}

export function getPlan() {
  const store = getStore();
  const co = store.initialized ? store.company : ensureSeeded().company;
  return PLANS.find((p) => p.id === co.plan) || PLANS[0];
}

export async function setPlan(planId = "Freemium", options = {}) {
  const store = getStore();
  store.company = store.company || {};
  // Enforce Freemium as the only active plan in Phase 1 (FSD-003 BR-002)
  const targetPlan = PLANS.find((p) => p.id === planId && p.enabled);
  const activePlanId = targetPlan ? targetPlan.id : "Freemium";
  store.company.plan = activePlanId;
  store.quota = store.quota || {};
  store.quota.plan = activePlanId;
  store.company.billingCycle = options.billingCycle || store.company.billingCycle || "monthly";
  store.company.subscriptionRenewsAt = options.renewsAt || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  store.company.subscriptionStatus = options.status || "active";
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.updateCompanyProfile({ subscription_tier: planId });
    } catch (e) {
      console.warn("Could not sync subscription plan to backend:", e.message);
    }
  }
  return store.company;
}

export function getBillingInfo() {
  const store = getStore();
  const co = store.company || {};
  return {
    vatTaxCode: store.billingInfo?.vatTaxCode || co.taxCode || co.tax_code || "0312345678",
    vatCompanyName: store.billingInfo?.vatCompanyName || co.legalName || co.legal_name || co.name || "TechCorp Vietnam Co., Ltd",
    vatAddress: store.billingInfo?.vatAddress || co.address || "Tòa nhà Innovation, 123 Đường Nguyễn Huệ, Quận 1, TP. Hồ Chí Minh",
    vatEmail: store.billingInfo?.vatEmail || co.billingEmail || co.contactEmail || "accounting@company.vn",
    autoRenew: store.billingInfo?.autoRenew !== false,
    billingCycle: "monthly",
    renewsAt: co.subscriptionRenewsAt || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    status: co.subscriptionStatus || "active",
    invoices: store.billingInfo?.invoices || [],
  };
}

export function saveBillingInfo(patch) {
  const store = getStore();
  store.billingInfo = {
    ...getBillingInfo(),
    ...patch,
  };
  write(store);
  return store.billingInfo;
}

export function getQuota() {
  const store = getStore();
  if (store.quota && store.quota.limit !== undefined) {
    return store.quota;
  }
  const co = store.initialized ? store.company : ensureSeeded().company;
  const plan = PLANS.find((p) => p.id === co.plan) || PLANS[0];
  const used = (store.jobs || []).filter((j) => j.status === "Published" || j.status === "Paused").length;
  return {
    plan: plan.id,
    limit: plan.postingLimit,
    used,
    remaining: plan.postingLimit === Infinity ? Infinity : Math.max(0, plan.postingLimit - used),
  };
}

// ---- JOBS -------------------------------------------------------------------

export function listJobs() {
  const store = getStore();
  const jobs = store.initialized ? store.jobs : ensureSeeded().jobs;
  return jobs.slice().sort((a, b) => ((a.createdAt || "") < (b.createdAt || "") ? 1 : -1));
}

export function getJob(id) {
  const store = getStore();
  const jobs = store.initialized ? store.jobs : ensureSeeded().jobs;
  return jobs.find((j) => String(j.id) === String(id)) || null;
}

export async function saveJob(job) {
  const store = getStore();
  let record = null;

  const rawStatus = (job.status || "published").toLowerCase();
  const displayStatus = rawStatus.charAt(0).toUpperCase() + rawStatus.slice(1);

  const skillsArr = Array.isArray(job.skills)
    ? job.skills
    : (typeof job.skills === "string" && job.skills ? job.skills.split(",").map((s) => s.trim()) : []);

  const salMin = job.salaryMin !== undefined && job.salaryMin !== ""
    ? Number(job.salaryMin)
    : (job.salary_min !== undefined && job.salary_min !== null && job.salary_min !== "" ? Number(job.salary_min) : null);

  const salMax = job.salaryMax !== undefined && job.salaryMax !== ""
    ? Number(job.salaryMax)
    : (job.salary_max !== undefined && job.salary_max !== null && job.salary_max !== "" ? Number(job.salary_max) : null);

  const effectiveDeadline = job.openUntilClosed ? null : (job.deadline || null);

  const outgoingPayload = {
    title: (job.title || "").trim(),
    department: (job.department || "").trim(),
    type: job.type || "Full-time",
    job_type: job.type || "Full-time",
    location: (job.location || "").trim(),
    city: (job.location || "").trim(),
    country: job.country || "Vietnam",
    salary_min: salMin,
    salary_max: salMax,
    salaryMin: salMin,
    salaryMax: salMax,
    salary_currency: job.salary_currency || "VND",
    negotiable: !!job.negotiable,
    is_negotiable: !!job.negotiable,
    description: job.description || "",
    skills: skillsArr,
    required_skills: skillsArr.join(", "),
    experience: job.experience || "2+ years",
    experience_level: job.experience || "Mid-level",
    education: job.education || "Bachelor's Degree",
    deadline: effectiveDeadline,
    expires_at: effectiveDeadline ? `${effectiveDeadline}T23:59:59` : null,
    openUntilClosed: Boolean(job.openUntilClosed || !effectiveDeadline),
    vacancies: Number(job.vacancies) || 1,
    documents: Array.isArray(job.documents) ? job.documents : ["CV / Resume"],
    status: rawStatus,
    ai_generated: Boolean(job.aiGenerated || job.ai_generated),
    salary_type: job.salaryType || job.salary_type || "Gross",
    salaryType: job.salaryType || job.salary_type || "Gross",
    attitude_type: job.attitudeType || job.attitude_type || "",
    attitudeType: job.attitudeType || job.attitude_type || "",
    social_type: job.socialType || job.social_type || "",
    socialType: job.socialType || job.social_type || "",
    personality_type: job.personalityType || job.personality_type || "",
    personalityType: job.personalityType || job.personality_type || "",
    overtime_willingness: job.overtimeWillingness || job.overtime_willingness || "",
    overtimeWillingness: job.overtimeWillingness || job.overtime_willingness || "",
    project_work_reqs: job.projectWorkReqs || job.project_work_reqs || "",
    projectWorkReqs: job.projectWorkReqs || job.project_work_reqs || "",
    questions: Array.isArray(job.questions) ? job.questions : [],
    allow_reapplication: Boolean(job.allowReapplication || job.allow_reapplication),
    allowReapplication: Boolean(job.allowReapplication || job.allow_reapplication),
  };

  if (job.id) {
    const isMockId = String(job.id).startsWith("JOB-");
    const existingIndex = store.jobs.findIndex((j) => String(j.id) === String(job.id));
    const mergedRecord = {
      ...(existingIndex >= 0 ? store.jobs[existingIndex] : {}),
      ...job,
      ...outgoingPayload,
      id: job.id,
      status: displayStatus,
    };

    if (existingIndex >= 0) {
      store.jobs[existingIndex] = mergedRecord;
    } else {
      store.jobs = [mergedRecord, ...store.jobs];
    }
    record = mergedRecord;
    write(store);

    if (getCompanyToken() && !isMockId) {
      try {
        const updated = await companyApi.updateCompanyJob(job.id, outgoingPayload);
        const updatedData = updated?.data || updated;
        if (updatedData && updatedData.id) {
          const finalRecord = {
            ...mergedRecord,
            ...updatedData,
            status: displayStatus,
          };
          store.jobs = store.jobs.map((j) => (String(j.id) === String(job.id) ? finalRecord : j));
          record = finalRecord;
          write(store);
        }
      } catch (e) {
        throw e;
      }
    }
    return record;
  }

  const id = "JOB-" + (2100 + store.jobs.length + Math.floor(Math.random() * 100));
  record = {
    id,
    status: displayStatus,
    createdAt: new Date().toISOString().slice(0, 10),
    aiGenerated: false,
    applicantCount: 0,
    ...job,
    ...outgoingPayload,
  };
  store.jobs = [record, ...store.jobs];
  write(store);

  if (getCompanyToken()) {
    try {
      const created = await companyApi.createCompanyJob(outgoingPayload);
      const createdData = created?.data || created;
      if (createdData && createdData.id) {
        store.jobs = store.jobs.map((j) => (String(j.id) === String(id) ? {
          ...j,
          ...createdData,
          id: createdData.id,
          status: displayStatus,
        } : j));
        record = store.jobs.find((j) => String(j.id) === String(createdData.id)) || { ...record, id: createdData.id };
        write(store);
      }
    } catch (e) {
      throw e;
    }
  }

  return record;
}

export async function setJobStatus(id, status) {
  const store = getStore();
  const normalizedDisplay = status ? (status.charAt(0).toUpperCase() + status.slice(1).toLowerCase()) : "Published";
  const apiStatus = status ? status.toLowerCase() : "published";
  const prevJob = store.jobs.find((j) => String(j.id) === String(id));
  const prevStatus = prevJob?.status;
  store.jobs = store.jobs.map((j) => (String(j.id) === String(id) ? { ...j, status: normalizedDisplay } : j));
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.setCompanyJobStatus(id, apiStatus);
    } catch (e) {
      if (prevStatus !== undefined) {
        const latestStore = getStore();
        latestStore.jobs = latestStore.jobs.map((j) =>
          String(j.id) === String(id) ? { ...j, status: prevStatus } : j
        );
        write(latestStore);
      }
      throw e;
    }
  }
  return store.jobs;
}

export async function duplicateJob(id) {
  const store = getStore();
  const src = store.jobs.find((j) => String(j.id) === String(id));
  if (!src) return null;

  const copy = {
    ...src,
    id: "JOB-" + (2100 + store.jobs.length + Math.floor(Math.random() * 100)),
    title: src.title + " (Copy)",
    status: "Draft",
    applicantCount: 0,
    createdAt: new Date().toISOString().slice(0, 10),
  };
  store.jobs = [copy, ...store.jobs];
  write(store);

  if (getCompanyToken()) {
    try {
      const created = await companyApi.duplicateCompanyJob(id);
      const createdData = created?.data || created;
      if (createdData && createdData.id) {
        copy.id = createdData.id;
        write(store);
      }
    } catch (e) {
      throw e;
    }
  }

  return copy;
}

export async function deleteJob(id) {
  const store = getStore();
  const previousJobs = [...store.jobs];
  const isMockId = String(id).startsWith("JOB-");

  store.jobs = store.jobs.filter((j) => String(j.id) !== String(id));
  write(store);

  if (getCompanyToken() && !isMockId) {
    try {
      await companyApi.deleteCompanyJob(id);
    } catch (e) {
      // Rollback store if delete API failed
      store.jobs = previousJobs;
      write(store);
      throw e;
    }
  }
  return store.jobs;
}

// ---- CANDIDATES -------------------------------------------------------------

export function listCandidates() {
  const store = getStore();
  return (store.initialized ? store.candidates : ensureSeeded().candidates).slice();
}

export function getCandidate(id) {
  const store = getStore();
  const list = store.initialized ? store.candidates : ensureSeeded().candidates;
  return list.find((c) => String(c.id) === String(id)) || null;
}

export async function fetchApplicantDetail(applicationId) {
  if (getCompanyToken()) {
    try {
      const res = await companyApi.getApplicantDetail(applicationId);
      const data = res?.data || res;
      if (data && data.id) {
        const seeker = data.candidate || {};
        const fullCandidate = {
          id: data.id,
          jobId: data.job_id,
          jobTitle: data.job_title || "",
          name: data.name || seeker.name || "Anonymous",
          email: data.email || seeker.email || "",
          phone: data.phone || seeker.phone || "",
          headline: seeker.headline || data.headline || "",
          bio: seeker.bio || data.bio || "",
          city: seeker.city || data.city || "",
          country: seeker.country || data.country || "Vietnam",
          githubUrl: seeker.github_url || data.github_url || "",
          linkedinUrl: seeker.linkedin_url || data.linkedin_url || "",
          skills: seeker.skills || data.skills || data.candidate_skills || [],
          experienceYears: data.experienceYears ?? (seeker.experience_years || 0),
          educationLevel: data.educationLevel || "Bachelor's Degree",
          appliedDate: data.applied_date || (data.applied_at ? data.applied_at.slice(0, 10) : ""),
          stage: data.stage || (data.status ? (data.status.charAt(0).toUpperCase() + data.status.slice(1).toLowerCase()) : "Applied"),
          status: data.status,
          rating: data.rating || 4,
          matchScore: data.matchScore || data.match_score || 85,
          coverLetter: data.cover_letter || "",
          resumeUrl: data.resumeUrl || data.resume_url || "",
          resumeFileName: cleanResumeFileName(data.resumeFileName || data.resume_file_name || data.resume_name || data.resumeUrl || data.resume_url || "Candidate_Resume.pdf"),
          notes: Array.isArray(data.notes) ? data.notes : (data.recruiter_notes ? [{ id: 1, text: data.recruiter_notes, author: "Recruiter", at: data.applied_at || "" }] : []),
          feedbackOverdueCount: Number(data.feedback_overdue_count || 0),
          recruiterNotes: data.recruiter_notes || "",
          jobAvailability: seeker.job_availability || data.job_availability || "open_to_work",
          canViewVerificationDocuments: data.can_view_verification_documents ?? true,
          allow_recruiter_dm: Boolean(data.allow_recruiter_dm ?? seeker.allow_recruiter_dm_default),
          unread_dm_count: Number(data.unread_dm_count || 0),
          isViewed: Boolean(data.is_viewed),
          readAt: data.read_at || null,
          stageEnteredAt: data.stage_entered_at || null,
          daysInStage: data.days_in_stage ?? 0,
          isStalled: Boolean(data.is_stalled),
          stalledThresholdDays: data.stalled_threshold_days ?? 7,
          preferred_language: data.preferred_language || seeker.preferred_language || "vi",
          profileSnapshot: data.profile_snapshot || null,
          stageHistory: data.stage_history || [],
        };

        const store = getStore();
        if (Array.isArray(store.candidates)) {
          const idx = store.candidates.findIndex((c) => String(c.id) === String(applicationId));
          if (idx >= 0) {
            store.candidates[idx] = { ...store.candidates[idx], ...fullCandidate };
          } else {
            store.candidates.push(fullCandidate);
          }
          write(store);
        }
        return fullCandidate;
      }
    } catch (err) {
      console.warn("fetchApplicantDetail backend error, falling back to local:", err.message);
    }
  }
  return getCandidate(applicationId);
}

function applyStage(c, stage, reason) {
  const next = { ...c, stage };
  if (stage === "Rejected" && reason) {
    next.rejectionTemplateId = reason.templateId || "";
    next.rejectionNote = reason.note || "";
    next.rejectedAt = new Date().toISOString().slice(0, 10);
  }
  return next;
}

const BACKEND_STATUS_MAP = {
  "interview scheduled": "interviewing",
  "offer sent": "offer_sent",
  "post-hire tracking": "post_hire_tracking",
  "phone screening": "phone_screening",
  "on hold": "on hold",
};

export function toBackendApplicantStatus(stage) {
  const lower = (stage || "").trim().toLowerCase();
  return BACKEND_STATUS_MAP[lower] || lower;
}

export async function setCandidateStage(id, stage, reason, options = {}) {
  const store = getStore();
  const prevCandidate = store.candidates.find((c) => String(c.id) === String(id));
  store.candidates = store.candidates.map((c) => (String(c.id) === String(id) ? applyStage(c, stage, reason) : c));
  write(store);

  if (getCompanyToken()) {
    try {
      const backendStatus = toBackendApplicantStatus(stage);
      await companyApi.updateCandidateStage(id, {
        stage: backendStatus,
        status: backendStatus,
        recruiter_notes: reason?.note || reason?.rejectionNote || "",
        rejectionTemplateId: reason?.templateId,
        rejectionNote: reason?.note,
        suppress_notification: Boolean(options.suppressNotification),
        delay_hours: Number(options.delayHours ?? reason?.delayHours ?? 0),
        delay_seconds: Number(options.delaySeconds ?? 0),
        cancel_pending_notifications: Boolean(options.cancelPendingNotifications),
        language: reason?.lang,
      });
    } catch (e) {
      if (e?.status === 400 || e?.status === 422) {
        if (prevCandidate) {
          const latestStore = getStore();
          latestStore.candidates = latestStore.candidates.map((c) =>
            String(c.id) === String(id) ? prevCandidate : c
          );
          write(latestStore);
        }
        throw e;
      }
      console.warn("Backend updateCandidateStage notice (persisted in local store):", e.message);
    }
  }
  return store.candidates;
}

export async function bulkSetCandidateStage(ids, stage, reason, options = {}) {
  const store = getStore();
  const prevMap = new Map(
    store.candidates.filter((c) => ids.includes(c.id)).map((c) => [String(c.id), c])
  );
  store.candidates = store.candidates.map((c) => (ids.includes(c.id) ? applyStage(c, stage, reason) : c));
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.bulkUpdateCandidateStage({
        applicationIds: ids,
        stage: toBackendApplicantStatus(stage),
        rejectionTemplateId: reason?.templateId,
        rejectionNote: reason?.note,
        suppress_notification: Boolean(options.suppressNotification),
        delay_hours: Number(options.delayHours ?? reason?.delayHours ?? 0),
        delay_seconds: Number(options.delaySeconds ?? 0),
        language: reason?.lang,
      });
    } catch (e) {
      if (e?.status === 400 || e?.status === 422) {
        const latestStore = getStore();
        latestStore.candidates = latestStore.candidates.map((c) => prevMap.get(String(c.id)) || c);
        write(latestStore);
        throw e;
      }
      console.warn('Backend bulkUpdateCandidateStage error (persisted in local store):', e.message);
    }
  }
  return store.candidates;
}

export async function undoCandidateStageStore(items = []) {
  if (!Array.isArray(items) || items.length === 0) return { reverted: 0 };
  const store = getStore();
  const prevById = new Map(items.map((it) => [String(it.id), it.prevStage]));
  store.candidates = store.candidates.map((c) => {
    const prev = prevById.get(String(c.id));
    return prev ? { ...c, stage: prev } : c;
  });
  write(store);

  if (getCompanyToken()) {
    try {
      const payload = items.map((it) => ({
        application_id: it.id,
        previous_status: toBackendApplicantStatus(it.prevStage),
      }));
      return await companyApi.undoCandidateStage(payload);
    } catch (e) {
      console.warn("Backend undoCandidateStage error:", e.message);
    }
  }
  return { reverted: items.length };
}

export async function sendPendingCandidateNotificationsStore(applicationIds = []) {
  if (!Array.isArray(applicationIds) || applicationIds.length === 0) return { dispatched: 0 };
  if (getCompanyToken()) {
    try {
      return await companyApi.sendPendingCandidateNotifications(applicationIds);
    } catch (e) {
      console.warn("Backend sendPendingCandidateNotifications error:", e.message);
    }
  }
  return { dispatched: 0 };
}

export async function addCandidateNote(id, text, author) {
  // OTH-FR-007: the server records the real author and time; save there first so errors surface.
  let newNote = { id: "NOTE-" + Date.now(), text, author, at: new Date().toISOString() };
  if (getCompanyToken()) {
    const res = await companyApi.addCandidateNote(id, text);
    if (res?.data?.id) newNote = res.data;
  }
  const store = getStore();
  store.candidates = store.candidates.map((c) =>
    String(c.id) === String(id) ? { ...c, notes: [newNote, ...(c.notes || [])] } : c
  );
  write(store);
  return store.candidates.find((c) => String(c.id) === String(id));
}

export async function scheduleCandidateInterview(id, interviewData) {
  // Save on the server first: a failure must reach the user instead of a false "scheduled" message.
  if (getCompanyToken()) {
    await companyApi.scheduleCandidateInterview(id, interviewData);
  }
  const store = getStore();
  const scheduledAt = interviewData.scheduledAt || interviewData.at || new Date().toISOString();
  store.candidates = store.candidates.map((c) =>
    String(c.id) === String(id)
      ? {
        ...c,
        stage: "Interview Scheduled",
        interview: {
          round: interviewData.roundName || interviewData.round || "First Round",
          at: scheduledAt,
          status: "invited",
          mode: interviewData.mode || "video",
          location: interviewData.locationOrLink || interviewData.meetingLink || interviewData.location || "",
        },
      }
      : c
  );
  write(store);
  return store.candidates.find((c) => String(c.id) === String(id));
}

// ---- OTH-FR-007: interviews & interviewer feedback (server is the source of truth) ----
export async function listCandidateInterviews(applicationId) {
  const res = await companyApi.listCandidateInterviews(applicationId);
  return Array.isArray(res?.data) ? res.data : [];
}

export async function updateInterview(interviewId, body) {
  const res = await companyApi.updateInterview(interviewId, body);
  return res?.data;
}

export async function submitInterviewFeedback(interviewId, body) {
  const res = await companyApi.submitInterviewFeedback(interviewId, body);
  return res?.data;
}

export async function listPendingFeedback(scope = "mine") {
  if (!getCompanyToken()) return [];
  const res = await companyApi.listPendingFeedback(scope);
  return Array.isArray(res?.data) ? res.data : [];
}

export async function setCandidateRating(id, rating) {
  const store = getStore();
  store.candidates = store.candidates.map((c) =>
    String(c.id) === String(id) ? { ...c, rating, matchScore: rating * 20 } : c
  );
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.updateCandidateRating(id, rating);
    } catch (e) {
      console.warn("setCandidateRating error:", e.message);
    }
  }
  return store.candidates.find((c) => String(c.id) === String(id));
}

export async function fetchCandidatesPaginated(options = {}) {
  if (getCompanyToken()) {
    try {
      const res = await companyApi.listCompanyCandidates(options);
      const data = res?.data || res?.items || (Array.isArray(res) ? res : []);
      const pagination = res?.pagination || {
        total_items: data.length,
        total_pages: 1,
        page: options.page || 1,
        page_size: options.pageSize || 25,
      };

      const mapped = data.map((c) => ({
        id: c.id,
        jobId: c.job_id || c.jobId,
        jobTitle: c.job_title || c.jobTitle || "",
        name: c.candidate_name || c.name || "Anonymous",
        email: c.candidate_email || c.email || "",
        phone: c.candidate_phone || c.phone || "",
        experienceYears: c.candidate_experience_years || c.experience_years || c.experienceYears || 0,
        educationLevel: c.education_level || c.educationLevel || "Bachelor's Degree",
        appliedDate: c.applied_date || (c.applied_at ? c.applied_at.slice(0, 10) : "") || c.appliedDate,
        stage: c.stage || (c.status ? (c.status.charAt(0).toUpperCase() + c.status.slice(1).toLowerCase()) : "Applied"),
        rating: c.rating || 4,
        matchScore: c.matchScore || (c.rating ? Math.round(c.rating * 20) : (c.match_score || 85)),
        skills: c.candidate_skills || c.skills || [],
        coverLetter: c.cover_letter || c.coverLetter || "",
        resumeUrl: c.resume_url || c.resumeUrl || "",
        resumeFileName: cleanResumeFileName(c.resume_file_name || c.resumeFileName || c.resume_name || c.resume_url || "Resume.pdf"),
        notes: Array.isArray(c.notes) ? c.notes : (c.recruiter_notes ? [{ id: 1, text: c.recruiter_notes, author: "Recruiter", at: c.applied_at || "" }] : []),
        feedbackOverdueCount: Number(c.feedback_overdue_count || 0),
        portfolio: c.portfolio || { url: c.portfolio_url || "", items: c.portfolio_items || [] },
        portfolioItems: c.portfolio_items || c.portfolio?.items || c.projects || [],
        answers: c.answers || null,
        questions: c.questions || null,
        hasAnswers: Boolean(c.answers && (typeof c.answers === "object" ? Object.keys(c.answers).length > 0 : true)),
        rejectionTemplateId: c.rejection_template_id || c.rejectionTemplateId,
        rejectionNote: c.rejection_note || c.rejectionNote,
        rejectedAt: c.rejected_at || c.rejectedAt,
        allow_recruiter_dm: Boolean(c.allow_recruiter_dm),
        unread_dm_count: Number(c.unread_dm_count || 0),
        isViewed: Boolean(c.is_viewed),
        readAt: c.read_at || null,
        stageEnteredAt: c.stage_entered_at || null,
        daysInStage: c.days_in_stage ?? 0,
        isStalled: Boolean(c.is_stalled),
        stalledThresholdDays: c.stalled_threshold_days ?? 7,
        preferred_language: c.preferred_language || "vi",
      }));

      return {
        candidates: mapped,
        pagination: {
          total: pagination.total_items ?? pagination.total ?? mapped.length,
          totalPages: pagination.total_pages ?? pagination.totalPages ?? 1,
          page: pagination.page || 1,
          pageSize: pagination.page_size || options.pageSize || 25,
          hasNext: pagination.has_next,
          hasPrev: pagination.has_prev,
        }
      };
    } catch (err) {
      console.warn("fetchCandidatesPaginated backend error, falling back to local store:", err.message);
    }
  }

  // Fallback to local store
  const store = getStore();
  let list = (store.initialized ? store.candidates : ensureSeeded().candidates).slice();

  if (options.jobId) {
    list = list.filter((c) => String(c.jobId) === String(options.jobId));
  }
  if (options.stage && options.stage !== "All") {
    list = list.filter((c) => (c.stage || "").toLowerCase() === options.stage.toLowerCase());
  }
  if (options.search) {
    const s = options.search.toLowerCase();
    list = list.filter(
      (c) =>
        (c.name || "").toLowerCase().includes(s) ||
        (c.email || "").toLowerCase().includes(s) ||
        (c.jobTitle || "").toLowerCase().includes(s)
    );
  }
  if (options.minScore) {
    list = list.filter((c) => (c.matchScore || 0) >= options.minScore);
  }
  if (options.minExperience !== undefined && options.minExperience !== null) {
    list = list.filter((c) => (c.experienceYears || 0) >= options.minExperience);
  }
  if (options.maxExperience !== undefined && options.maxExperience !== null) {
    list = list.filter((c) => (c.experienceYears || 0) <= options.maxExperience);
  }

  // Sort
  list.sort((a, b) => {
    if (options.sortBy === "score" || options.sortBy === "rating") {
      return (b.matchScore || 0) - (a.matchScore || 0);
    }
    if (options.sortBy === "experience") {
      return (b.experienceYears || 0) - (a.experienceYears || 0);
    }
    if (options.sortBy === "name") {
      return (a.name || "").localeCompare(b.name || "");
    }
    return (a.appliedDate || "") < (b.appliedDate || "") ? 1 : -1;
  });

  const page = options.page || 1;
  const pageSize = options.pageSize || 25;
  const total = list.length;
  const totalPages = Math.ceil(total / pageSize) || 1;
  const offset = (page - 1) * pageSize;
  const pagedList = list.slice(offset, offset + pageSize);

  return {
    candidates: pagedList,
    pagination: {
      total,
      totalPages,
      page,
      pageSize,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    }
  };
}

export async function fetchStageCounts(jobId = null) {
  if (getCompanyToken()) {
    try {
      const res = await companyApi.getCompanyCandidateCounts({ jobId });
      if (res?.data) {
        return res.data;
      }
    } catch (e) {
      console.warn("fetchStageCounts backend error, calculating from local store:", e.message);
    }
  }

  // Fallback to local store counts
  const store = getStore();
  let list = (store.initialized ? store.candidates : ensureSeeded().candidates).slice();
  if (jobId) {
    list = list.filter((c) => String(c.jobId) === String(jobId));
  }

  const counts = {
    Total: list.length,
    Applied: 0,
    Screening: 0,
    Shortlisted: 0,
    "Interview Scheduled": 0,
    "Offer Sent": 0,
    Hired: 0,
    Rejected: 0,
  };

  list.forEach((c) => {
    if (counts[c.stage] !== undefined) {
      counts[c.stage]++;
    } else {
      counts.Applied++;
    }
  });

  return counts;
}

// ---- TEAM / INVITATIONS -----------------------------------------------------

export function listTeam() {
  const store = getStore();
  return (store.initialized ? store.team : ensureSeeded().team).slice();
}

export async function updateMemberRole(id, role) {
  const store = getStore();
  const target = (store.team || []).find((m) => String(m.id) === String(id));
  if (target && target.status === "Active") {
    const isSoleAdmin =
      (normalizeRole(target.role) === "company_admin" || target.role === "Company Admin") &&
      (store.team || []).filter(
        (m) => (normalizeRole(m.role) === "company_admin" || m.role === "Company Admin") && m.status === "Active"
      ).length <= 1;
    if (isSoleAdmin && normalizeRole(role) !== "company_admin") {
      throw new Error("Cannot demote the sole active Company Administrator.");
    }
  }
  store.team = store.team.map((m) => (String(m.id) === String(id) ? { ...m, role } : m));
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.updateTeamMemberRole(id, role);
    } catch (e) {
      console.warn("Failed to update team member role on backend:", e.message || e);
    }
  }
  return store.team;
}

export async function revokeMember(id) {
  const store = getStore();
  const target = (store.team || []).find((m) => String(m.id) === String(id));
  if (target) {
    const isSoleAdmin =
      (normalizeRole(target.role) === "company_admin" || target.role === "Company Admin") &&
      (store.team || []).filter(
        (m) => (normalizeRole(m.role) === "company_admin" || m.role === "Company Admin") && m.status === "Active"
      ).length <= 1;
    if (isSoleAdmin) {
      throw new Error("Cannot revoke the sole active Company Administrator.");
    }
  }
  store.team = store.team.map((m) => (String(m.id) === String(id) ? { ...m, status: "Inactive" } : m));
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.setTeamMemberStatus(id, "Inactive");
    } catch (e) {
      console.warn("Failed to revoke member on backend:", e.message || e);
    }
  }
  return store.team;
}

function countOccupiedSeats(store) {
  const activeCount = (store.team || []).filter((m) => m.status === "Active").length;
  const pendingCount = (store.invitations || []).filter((i) => i.status === "Pending").length;
  return activeCount + pendingCount;
}

export async function reactivateMember(id) {
  const store = getStore();
  const target = (store.team || []).find((m) => String(m.id) === String(id));
  if (target && target.status !== "Active" && countOccupiedSeats(store) >= MAX_TEAM_COUNT) {
    throw new Error(`Maximum team limit of ${MAX_TEAM_COUNT} members reached on the Freemium plan.`);
  }
  if (getCompanyToken()) {
    await companyApi.setTeamMemberStatus(id, "Active");
  }
  store.team = store.team.map((m) => (String(m.id) === String(id) ? { ...m, status: "Active" } : m));
  write(store);
  return store.team;
}

export function listInvitations() {
  const store = getStore();
  const raw = (store.initialized ? store.invitations : ensureSeeded().invitations) || [];
  const now = new Date().toISOString().slice(0, 10);
  return raw.map((inv) => {
    if (inv.status === "Pending" && inv.expiry && inv.expiry < now) {
      return { ...inv, status: "Expired" };
    }
    return inv;
  });
}

export async function addInvitation({ email, role, message }) {
  const store = getStore();
  if (normalizeRole(role) === "company_admin") {
    throw new Error("Company Admin role cannot be assigned via invitation. Invite as HR / Recruiter or another role instead.");
  }
  const normalizedEmail = (email || "").trim().toLowerCase();

  // 1. Check if email already belongs to an active team member
  const isExistingMember = (store.team || []).some(
    (m) => (m.email || "").trim().toLowerCase() === normalizedEmail && m.status === "Active"
  );
  if (isExistingMember) {
    throw new Error(`User with email "${email.trim()}" is already an active member of this workspace.`);
  }

  // 2. Check if there is already an active pending invitation
  const hasActiveInvite = (store.invitations || []).some(
    (i) => (i.email || "").trim().toLowerCase() === normalizedEmail && i.status === "Pending"
  );
  if (hasActiveInvite) {
    throw new Error(`An active pending invitation has already been sent to "${email.trim()}". You can resend or revoke it from the table.`);
  }

  // 3. Enforce max team seat limit on Freemium plan (6 active + pending seats)
  if (countOccupiedSeats(store) >= MAX_TEAM_COUNT) {
    throw new Error(`Maximum team limit of ${MAX_TEAM_COUNT} members reached on the Freemium plan.`);
  }

  let inviteRecord = {
    id: "INV-" + Date.now(),
    email: email.trim(),
    role,
    message: message || "",
    sentDate: new Date().toISOString().slice(0, 10),
    expiry: daysAhead(3),
    status: "Pending",
  };

  if (getCompanyToken()) {
    try {
      const res = await companyApi.inviteTeamMember({ email: email.trim(), role, message });
      const created = res?.data;
      if (created) {
        inviteRecord = {
          ...inviteRecord,
          ...created,
          id: created.id || inviteRecord.id,
        };
      }
    } catch (e) {
      throw e;
    }
  }

  store.invitations = [inviteRecord, ...(store.invitations || []).filter((i) => i.email !== email.trim())];
  write(store);
  return inviteRecord;
}

export async function resendInvitation(id) {
  const store = getStore();
  store.invitations = (store.invitations || []).map((i) =>
    String(i.id) === String(id)
      ? { ...i, sentDate: new Date().toISOString().slice(0, 10), expiry: daysAhead(3), status: "Pending" }
      : i
  );
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.resendTeamInvitation(id);
    } catch (e) {
      console.warn("Failed to resend invitation on backend:", e.message || e);
    }
  }
  return store.invitations;
}

export async function revokeInvitation(id) {
  const store = getStore();
  store.invitations = (store.invitations || []).map((i) =>
    String(i.id) === String(id) ? { ...i, status: "Revoked" } : i
  );
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.revokeTeamInvitation(id);
    } catch (e) {
      console.warn("Failed to revoke invitation on backend:", e.message || e);
    }
  }
  return store.invitations;
}
// ---- NOTIFICATIONS ----------------------------------------------------------

export function listNotifications() {
  const store = getStore();
  return (store.initialized ? store.notifications : ensureSeeded().notifications).slice().sort((a, b) => (a.date < b.date ? 1 : -1));
}

export function unreadNotificationCount() {
  const store = getStore();
  return (store.initialized ? store.notifications : ensureSeeded().notifications).filter((n) => !n.read).length;
}

export function markNotificationRead(id) {
  const store = getStore();
  store.notifications = (store.notifications || []).map((n) => (String(n.id) === String(id) ? { ...n, read: true } : n));
  if (typeof id === "number" || !String(id).startsWith("notif-")) {
    companyApi.markCompanyNotificationRead(id).catch(() => {});
  }
  return write(store).notifications;
}

export function markAllNotificationsRead() {
  const store = getStore();
  store.notifications = (store.notifications || []).map((n) => ({ ...n, read: true }));
  companyApi.markAllCompanyNotificationsRead().catch(() => {});
  return write(store).notifications;
}

// ---- SETTINGS ---------------------------------------------------------------

export function getSettings() {
  const store = getStore();
  return (store.initialized ? store.settings : ensureSeeded().settings);
}

export async function saveSettings(patch) {
  const store = getStore();
  store.settings = { ...store.settings, ...patch };
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.updateCompanyProfile({ settings: store.settings });
    } catch (e) {
      console.warn("Could not sync settings to backend:", e.message);
    }
  }
  return store.settings;
}

function currentEmailTemplates(store) {
  return DEFAULT_EMAIL_TEMPLATES;
}

export function listEmailTemplates(category = "all") {
  const store = getStore();
  const all = currentEmailTemplates(store);
  if (!category || category === "all") return all.slice();
  return all.filter((t) => (t.category || "rejection") === category).slice();
}

export function getEmailTemplate(id) {
  const store = getStore();
  const all = currentEmailTemplates(store);
  return all.find((t) => String(t.id) === String(id)) || null;
}

export async function saveEmailTemplate(tpl) {
  const store = getStore();
  let list = currentEmailTemplates(store).slice();
  const isNew = !tpl.id || !list.some((x) => String(x.id) === String(tpl.id));
  const id = isNew ? "TPL-" + Date.now() : tpl.id;
  const record = {
    id,
    title: tpl.title || "Untitled Template",
    category: tpl.category || "rejection",
    subject: tpl.subject || "Thông báo từ {{company_name}}",
    body: tpl.body || "",
    isDefault: Boolean(tpl.isDefault),
    updatedAt: new Date().toISOString(),
  };

  if (record.isDefault) {
    list = list.map((item) =>
      item.category === record.category ? { ...item, isDefault: false } : item
    );
  }

  if (isNew) {
    list.push(record);
  } else {
    list = list.map((item) => (String(item.id) === String(id) ? { ...item, ...record } : item));
  }

  store.settings.pipeline = {
    ...store.settings.pipeline,
    emailTemplates: list,
    rejectionTemplates: list.filter((t) => (t.category || "rejection") === "rejection"),
  };
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.updateCompanyProfile({ settings: store.settings });
    } catch (e) {}
  }
  return record;
}

export async function deleteEmailTemplate(id) {
  const store = getStore();
  let list = currentEmailTemplates(store).slice();
  list = list.filter((t) => String(t.id) !== String(id));

  store.settings.pipeline = {
    ...store.settings.pipeline,
    emailTemplates: list,
    rejectionTemplates: list.filter((t) => (t.category || "rejection") === "rejection"),
  };
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.updateCompanyProfile({ settings: store.settings });
    } catch (e) {}
  }
  return list;
}

export async function setDefaultEmailTemplate(id, category) {
  const store = getStore();
  let list = currentEmailTemplates(store).slice();
  list = list.map((t) => {
    if (t.category === category) {
      return { ...t, isDefault: String(t.id) === String(id) };
    }
    return t;
  });

  store.settings.pipeline = {
    ...store.settings.pipeline,
    emailTemplates: list,
    rejectionTemplates: list.filter((t) => (t.category || "rejection") === "rejection"),
  };
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.updateCompanyProfile({ settings: store.settings });
    } catch (e) {}
  }
  return list;
}

export async function resetEmailTemplatesToDefault() {
  const store = getStore();
  store.settings.pipeline = {
    ...store.settings.pipeline,
    emailTemplates: DEFAULT_EMAIL_TEMPLATES,
    rejectionTemplates: DEFAULT_EMAIL_TEMPLATES.filter((t) => t.category === "rejection"),
  };
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.updateCompanyProfile({ settings: store.settings });
    } catch (e) {}
  }
  return DEFAULT_EMAIL_TEMPLATES;
}

export function renderEmailTemplate(templateText, vars = {}) {
  if (!templateText) return "";
  let rendered = templateText;
  const map = {
    "{{candidate_name}}": vars.candidateName || vars.candidate_name || "Nguyễn Văn An",
    "{{job_title}}": vars.jobTitle || vars.job_title || "Senior Software Engineer",
    "{{company_name}}": vars.companyName || vars.company_name || "LàmViec360",
    "{{date}}": vars.date || new Date().toLocaleDateString("vi-VN"),
    "{{interview_date}}": vars.interviewDate || vars.interview_date || "25/11/2026",
    "{{interview_time}}": vars.interviewTime || vars.interview_time || "14:00 (GMT+7)",
    "{{interview_link}}": vars.interviewLink || vars.interview_link || "https://meet.google.com/lv360-meet-xyz",
    "{{interview_location}}": vars.interviewLocation || vars.interview_location || "Phòng họp A, Tầng 8 - Bitexco Financial Tower, TP.HCM",
    "{{sender_name}}": vars.senderName || vars.sender_name || "Nguyễn Thị Mai (HR Manager)",
    "{{rejection_reason}}": vars.rejectionReason || vars.rejection_reason || "Yêu cầu kinh nghiệm chuyên sâu",
    "{{notes}}": vars.notes || "",
  };
  Object.keys(map).forEach((token) => {
    rendered = rendered.split(token).join(map[token]);
  });
  return rendered;
}

export async function sendStageChangeEmail(candidate, stage, job = null, customReason = null) {
  if (!candidate) return null;
  const store = getStore();
  const companyName = store.company?.name || "LàmViệc360";
  const jobTitle = candidate.jobTitle || job?.title || "Position";

  // Detect candidate/employee preferred language (vi or en)
  const candidateLang = (
    candidate.preferred_language ||
    candidate.preferredLanguage ||
    candidate.lang ||
    customReason?.lang ||
    "vi"
  ).toLowerCase().startsWith("en") ? "en" : "vi";

  // Select appropriate template by stage and language
  const templates = currentEmailTemplates(store);
  let template = null;
  const s = (stage || "").toLowerCase();

  if (s.includes("interview")) {
    // Interview Invitation email disabled per requirement
    return null;
  } else if (s.includes("offer")) {
    template = templates.find((t) => t.category === "offer" && t.lang === candidateLang) ||
      templates.find((t) => t.category === "offer");
  } else if (s.includes("shortlist")) {
    template = templates.find((t) => t.category === "shortlist" && t.lang === candidateLang) ||
      templates.find((t) => t.category === "shortlist");
  } else if (s.includes("hire")) {
    template = templates.find((t) => t.category === "hired" && t.lang === candidateLang) ||
      templates.find((t) => t.category === "hired");
  } else if (s.includes("screen")) {
    template = templates.find((t) => t.category === "screening" && t.lang === candidateLang) ||
      templates.find((t) => t.category === "screening");
  } else if (s.includes("reject")) {
    let customTpl = null;
    if (customReason?.templateId) {
      customTpl = templates.find((t) => String(t.id) === String(customReason.templateId));
      if (!customTpl && customReason.templateId) {
        customTpl = templates.find((t) => t.code === customReason.templateId && t.lang === candidateLang);
      }
    }
    const defaultRejectionTpl =
      templates.find((t) => t.category === "rejection" && t.lang === candidateLang && t.isDefault) ||
      templates.find((t) => t.category === "rejection" && t.lang === candidateLang) ||
      templates.find((t) => t.category === "rejection");
    template = customTpl || defaultRejectionTpl;
  } else {
    template = {
      subject: candidateLang === "en"
        ? `Update regarding your application for ${jobTitle} at ${companyName}`
        : `Cập nhật trạng thái hồ sơ ứng tuyển ${jobTitle} tại ${companyName}`,
      body: candidateLang === "en"
        ? `Dear {{candidate_name}},\n\nYour application for ${jobTitle} at ${companyName} has been moved to: ${stage}.\n\nThank you for your interest.\n\nWarm regards,\n${companyName}`
        : `Kính gửi {{candidate_name}},\n\nHồ sơ ứng tuyển của bạn cho vị trí ${jobTitle} tại ${companyName} đã được chuyển sang giai đoạn: ${stage}.\n\nCảm ơn sự quan tâm của bạn dành cho công ty.\n\nTrân trọng,\n${companyName}`,
    };
  }

  const interviewDate = new Date(Date.now() + 3 * 86400000).toLocaleDateString("vi-VN");
  const renderedSubject = renderEmailTemplate(template.subject, {
    candidateName: candidate.name,
    jobTitle,
    companyName,
    interviewDate,
  });
  const renderedBody = renderEmailTemplate(template.body, {
    candidateName: candidate.name,
    jobTitle,
    companyName,
    interviewDate,
    interviewTime: "14:00 (GMT+7)",
    interviewLink: "https://meet.google.com/lv360-interview",
    senderName: store.auth?.name || "HR Team",
  });

  const emailLog = {
    id: `email_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    candidateId: candidate.id,
    candidateEmail: candidate.email,
    stage,
    subject: renderedSubject,
    body: renderedBody,
    sentAt: new Date().toISOString(),
    status: "sent",
  };

  // Append email log to candidate record in local store
  store.candidates = store.candidates.map((c) => {
    if (String(c.id) === String(candidate.id)) {
      const emailHistory = c.emailHistory || [];
      return {
        ...c,
        emailHistory: [emailLog, ...emailHistory],
        lastEmailSentAt: emailLog.sentAt,
      };
    }
    return c;
  });

  // Add notification in company notifications center
  store.notifications = [
    {
      id: `notif_${Date.now()}`,
      type: "email_sent",
      title: `Email sent to ${candidate.name}`,
      body: `Stage updated to "${stage}". Email "${renderedSubject}" sent to ${candidate.email || "candidate"}.`,
      date: new Date().toISOString().slice(0, 10),
      read: false,
    },
    ...(store.notifications || []),
  ];

  write(store);
  return emailLog;
}

// Backwards-compatible rejection template functions
export function listRejectionTemplates() {
  const store = getStore();
  const all = currentEmailTemplates(store);
  return all.filter((t) => (t.category || "rejection") === "rejection").slice();
}

export async function addRejectionTemplate({ title, body, subject }) {
  return saveEmailTemplate({
    title,
    body,
    subject: subject || "Cập nhật về hồ sơ ứng tuyển {{job_title}} tại {{company_name}}",
    category: "rejection",
    isDefault: false,
  });
}

export async function updateRejectionTemplate(id, patch) {
  const tpl = getEmailTemplate(id) || { id, title: "", body: "", category: "rejection" };
  await saveEmailTemplate({ ...tpl, ...patch });
  return listRejectionTemplates();
}

export async function deleteRejectionTemplate(id) {
  await deleteEmailTemplate(id);
  return listRejectionTemplates();
}

export async function purgeRejectedCandidates(months) {
  const store = getStore();
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - (months || 6));
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  const before = store.candidates.length;
  store.candidates = (store.candidates || []).filter(
    (c) => !(c.stage === "Rejected" && (c.rejectedAt || c.appliedDate) < cutoffStr)
  );
  write(store);

  if (getCompanyToken()) {
    try {
      await companyApi.purgeCompanyData(months);
    } catch (e) {
      throw e;
    }
  }
  return before - store.candidates.length;
}

// ---- VERIFICATION & APPROVAL ------------------------------------------------

export function setRegisteredAuth(user, companyData) {
  const store = getStore();
  store.initialized = true;
  const email = user?.email || companyData?.email || "";
  const name = user?.full_name || companyData?.name || companyData?.contact_name || "";
  store.auth = {
    ...store.auth,
    loggedIn: true,
    email,
    name,
    role: "Company Admin",
  };
  store.company = {
    ...store.company,
    ...companyData,
    email,
    emailVerified: false,
    approvalStatus: "pending",
  };
  write(store);
  if (typeof window !== "undefined") {
    localStorage.setItem("lv360_company_email", email);
  }
  return store;
}

export async function verifyCompanyEmail(email, code) {
  const store = getStore();
  const targetEmail =
    email ||
    (typeof window !== "undefined" ? localStorage.getItem("lv360_company_email") : "") ||
    store.company?.email ||
    store.auth?.email;

  const res = await companyAuth.verifyCompanyEmail({ email: targetEmail, code });

  store.company = { ...store.company, emailVerified: true };
  if (store.auth) {
    store.auth.emailVerified = true;
  }
  write(store);
  return res || store.company;
}

export async function resendVerificationCode(email) {
  const store = getStore();
  const targetEmail =
    email ||
    (typeof window !== "undefined" ? localStorage.getItem("lv360_company_email") : "") ||
    store.company?.email ||
    store.auth?.email;

  return companyAuth.sendCompanyVerificationEmail({ email: targetEmail });
}

export async function requestPasswordReset(email) {
  const store = getStore();
  const targetEmail =
    (email ||
    (typeof window !== "undefined" ? localStorage.getItem("lv360_company_email") : "") ||
    store.company?.email ||
    store.auth?.email || "").trim();

  if (!targetEmail) throw new Error("Work email is required");
  return companyAuth.forgotPassword(targetEmail);
}

export async function verifyPasswordResetOtp({ email, code }) {
  const store = getStore();
  const targetEmail =
    (email ||
    (typeof window !== "undefined" ? localStorage.getItem("lv360_company_email") : "") ||
    store.company?.email ||
    store.auth?.email || "").trim();

  if (!targetEmail) throw new Error("Work email is required");
  if (!code) throw new Error("Verification code is required");
  return companyAuth.verifyResetOtp({ email: targetEmail, code });
}

export async function completePasswordReset({ token, email, code, newPassword }) {
  if (!newPassword) throw new Error("New password is required");
  return companyAuth.resetPassword({
    token,
    email,
    code,
    new_password: newPassword,
  });
}


export function setApprovalStatus(status) {
  const store = getStore();
  store.company = { ...store.company, approvalStatus: status };
  return write(store).company;
}

// ---- DASHBOARD ROLLUPS ------------------------------------------------------

export function getDashboard() {
  const store = getStore();
  const jobs = store.initialized ? store.jobs : ensureSeeded().jobs;
  const candidates = store.initialized ? store.candidates : ensureSeeded().candidates;
  const activeJobs = jobs.filter((j) => j.status === "Published").length;
  const quota = getQuota();
  const applications = candidates.length;
  const interviewsThisWeek = candidates.filter((c) => c.stage === "Interview Scheduled").length;
  const filledMtd = candidates.filter((c) => c.stage === "Hired").length;
  return { activeJobs, quota, applications, interviewsThisWeek, filledMtd, plan: getPlan() };
}

export function resetAll() {
  removeCompanyToken();
  if (typeof window !== "undefined") {
    try {
      localStorage.removeItem(KEY);
    } catch (e) { }
  }
  write(emptyStore());
}

export function getMockVerificationDocsForCandidate(candidateName = "Candidate") {
  const cleanName = String(candidateName || "Candidate").replace(/\s+/g, "_");
  return [
    {
      id: "DOC-PAYSLIP-1",
      category: "payslip",
      title: "Bảng lương 3 tháng gần nhất (Payslip)",
      file_name: `${cleanName}_Payslip_Q3.pdf`,
      mime_type: "application/pdf",
      size_bytes: 345280,
      is_encrypted: true,
      created_at: new Date(Date.now() - 5 * 86400000).toISOString(),
      verified: true,
      period: "Tháng 07 - Tháng 09/2024",
      employer: "Tập đoàn Công nghệ Alpha / Alpha Tech Corp",
      gross_salary: "35,000,000 VND",
      net_salary: "29,850,000 VND",
      bhxh: "2,800,000 VND",
      tax: "2,350,000 VND",
    },
    {
      id: "DOC-RELIEVING-1",
      category: "relieving",
      title: "Thư xác nhận thôi việc (Relieving Letter)",
      file_name: `Relieving_Letter_${cleanName}.pdf`,
      mime_type: "application/pdf",
      size_bytes: 184320,
      is_encrypted: true,
      created_at: new Date(Date.now() - 12 * 86400000).toISOString(),
      verified: true,
      employer: "Công ty Cổ phần Phần mềm V-Soft",
      designation: "Senior Software Engineer",
      tenure: "15/03/2021 – 31/08/2024",
      conduct: "Exemplary professional conduct, all company assets returned",
    },
    {
      id: "DOC-CONTRACT-1",
      category: "contract",
      title: "Hợp đồng lao động trước đây (Prior Contract)",
      file_name: `Employment_Contract_2021_2024.pdf`,
      mime_type: "application/pdf",
      size_bytes: 492000,
      is_encrypted: true,
      created_at: new Date(Date.now() - 25 * 86400000).toISOString(),
      verified: true,
      employer: "Công ty Cổ phần Phần mềm V-Soft",
      contract_no: "HDLD-2021/VS-089",
      role: "Kỹ sư Phần mềm Cao cấp",
      type: "Hợp đồng lao động không xác định thời hạn",
    },
    {
      id: "DOC-DEGREE-1",
      category: "certificate",
      title: "Bằng Cử nhân Công nghệ Thông tin & Chứng chỉ",
      file_name: `Degree_Computer_Science_HCMUS.pdf`,
      mime_type: "application/pdf",
      size_bytes: 624500,
      is_encrypted: true,
      created_at: new Date(Date.now() - 40 * 86400000).toISOString(),
      verified: true,
      institution: "Đại học Khoa học Tự nhiên - ĐHQG TP.HCM",
      degree: "Cử nhân Công nghệ Thông tin (Chính quy)",
      classification: "Loại Giỏi (Very Good)",
      year: "2019",
    },
  ];
}

export async function getApplicantVerificationDocuments(applicantId, candidateName = "Candidate") {
  if (getCompanyToken()) {
    try {
      const res = await companyApi.getApplicantVerificationDocuments(applicantId);
      if (res?.documents && res.documents.length > 0) {
        return res.documents;
      }
    } catch (e) {
      console.warn("Backend getApplicantVerificationDocuments failed, using fallback:", e.message);
    }
  }
  return getMockVerificationDocsForCandidate(candidateName);
}

export async function downloadApplicantVerificationDocument(applicantId, docId, fallbackFileName) {
  if (getCompanyToken()) {
    return companyApi.downloadApplicantVerificationDocument(applicantId, docId, fallbackFileName);
  }
  throw new Error("Authentication required to download verification documents");
}



export async function exportCandidatesCsv(filters = {}) {
  if (getCompanyToken()) {
    try {
      const csvData = await companyApi.exportCandidatesCsv(filters);
      return csvData;
    } catch (e) {
      console.warn("Backend CSV export failed, generating from store:", e.message);
    }
  }

  // Local CSV generation fallback
  const store = getStore();
  let list = (store.initialized ? store.candidates : ensureSeeded().candidates).slice();
  if (filters.jobId) {
    list = list.filter((c) => String(c.jobId) === String(filters.jobId));
  }
  if (filters.stage && filters.stage !== "All") {
    list = list.filter((c) => (c.stage || "").toLowerCase() === filters.stage.toLowerCase());
  }
  if (filters.search) {
    const s = filters.search.toLowerCase();
    list = list.filter(
      (c) =>
        (c.name || "").toLowerCase().includes(s) ||
        (c.email || "").toLowerCase().includes(s) ||
        (c.jobTitle || "").toLowerCase().includes(s)
    );
  }
  if (filters.minScore) {
    list = list.filter((c) => (c.matchScore || 0) >= filters.minScore);
  }
  if (filters.minExperience !== undefined && filters.minExperience !== null) {
    list = list.filter((c) => (c.experienceYears || 0) >= filters.minExperience);
  }
  if (filters.maxExperience !== undefined && filters.maxExperience !== null) {
    list = list.filter((c) => (c.experienceYears || 0) <= filters.maxExperience);
  }

  const escapeCsv = (val) => {
    if (val === null || val === undefined) return '""';
    const s = String(val).replace(/"/g, '""');
    return `"${s}"`;
  };

  const headers = [
    "Application ID", "Job Title", "Candidate Name", "Email", "Phone",
    "Stage", "Match Score", "Experience (Years)", "Education", "Applied Date"
  ];

  const rows = [headers.join(",")];
  for (const c of list) {
    rows.push([
      escapeCsv(c.id),
      escapeCsv(c.jobTitle),
      escapeCsv(c.name),
      escapeCsv(c.email),
      escapeCsv(c.phone),
      escapeCsv(c.stage),
      escapeCsv(c.matchScore),
      escapeCsv(c.experienceYears),
      escapeCsv(c.educationLevel),
      escapeCsv(c.appliedDate),
    ].join(","));
  }
  return "\uFEFF" + rows.join("\r\n");
}

// ── Talent Search & Candidate Contact Store Handlers (EMP-FR-026b, EMP-FR-030, EMP-FR-031) ──

export async function requestApplicantVerificationDocuments(applicantId, documentTypes = [], notes = "") {
  if (getCompanyToken()) {
    return companyApi.requestApplicantVerificationDocuments(applicantId, documentTypes, notes);
  }
  // Local simulated request
  const store = getStore();
  if (!store.documentRequests) store.documentRequests = [];
  const req = {
    id: `req-${Date.now()}`,
    applicationId: applicantId,
    documentTypes,
    notes,
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  store.documentRequests.push(req);
  return { success: true, data: req };
}

export async function searchTalentStore(params = {}) {
  const token = getCompanyToken();
  if (!token) {
    return {
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      totalPages: 1,
      unauthenticated: true,
    };
  }
  try {
    const res = await companyApi.searchTalent(params);
    const items = Array.isArray(res?.data) ? res.data : (Array.isArray(res?.items) ? res.items : []);
    const total = res?.pagination?.total_items ?? res?.total ?? items.length;
    return {
      items,
      total,
      page: res?.pagination?.page || 1,
      pageSize: res?.pagination?.page_size || 20,
      totalPages: res?.pagination?.total_pages || 1,
    };
  } catch (e) {
    console.warn("Backend searchTalent error:", e.message);
    return {
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      totalPages: 1,
      error: e.message,
    };
  }
}

export async function getTalentCandidateDetailStore(candidateId) {
  if (!getCompanyToken()) {
    return { candidate: null, contact_request: null };
  }
  try {
    const res = await companyApi.getTalentCandidateDetail(candidateId);
    const candidate = res?.data?.candidate || res?.data || res?.candidate || null;
    return {
      candidate,
      contact_request: res?.data?.contact_request || null,
    };
  } catch (e) {
    console.warn("Backend getTalentCandidateDetail error:", e.message);
    return { candidate: null, contact_request: null };
  }
}

export async function requestCandidateContactStore(candidateId, jobId = null, message = "") {
  if (!getCompanyToken()) {
    throw new Error("Authentication required to request candidate contact");
  }
  return companyApi.requestCandidateContact(candidateId, jobId, message);
}

export async function messageTalentCandidateStore(candidateId, jobId = null, message = "") {
  if (!getCompanyToken()) {
    throw new Error("Authentication required to message candidate");
  }
  return companyApi.messageTalentCandidate(candidateId, jobId, message);
}

export async function listCompanyMessageThreadsStore(params = {}) {
  if (!getCompanyToken()) return [];
  return companyApi.listCompanyMessageThreads(params);
}

export async function getApplicantMessagesStore(applicationId) {
  if (!getCompanyToken()) {
    throw new Error("Authentication required to view candidate messages");
  }
  return companyApi.getApplicantMessages(applicationId);
}

export async function sendApplicantMessageStore(applicationId, body) {
  if (!getCompanyToken()) {
    throw new Error("Authentication required to send candidate message");
  }
  return companyApi.sendApplicantMessage(applicationId, body);
}
