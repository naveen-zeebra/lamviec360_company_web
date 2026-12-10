import ReportsClient from "./ReportsClient";

export const metadata = {
  title: "Recruitment Reports | Company Workspace",
  description: "Hiring funnel, time in stage, time-to-hire and stalled candidates.",
};

export default function Page() {
  return <ReportsClient />;
}
