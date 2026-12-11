export type ReportStatus = "new" | "in_review" | "waiting" | "resolved";
export type Disposition = "suspicious" | "benign" | "needs_context";

export const REPORTER_CONCERNS = [
  { value: "unexpected_sender", label: "Unexpected sender" },
  { value: "unusual_link", label: "A link looked unusual" },
  { value: "password_or_mfa_request", label: "Asked for a password or MFA code" },
  { value: "payment_request", label: "Requested payment or a financial change" },
  { value: "unexpected_attachment", label: "Unexpected attachment" },
  { value: "urgent_or_threatening_language", label: "Urgent or threatening language" },
  { value: "something_else", label: "Something else" },
  { value: "unsure", label: "I’m not sure" },
] as const;

export const REPORTER_ACTIONS = [
  { value: "nothing_yet", label: "Nothing yet" },
  { value: "clicked_link", label: "Clicked a link" },
  { value: "opened_attachment", label: "Opened an attachment" },
  { value: "replied", label: "Replied to the message" },
  { value: "entered_credentials_or_mfa", label: "Entered a password or MFA code" },
  { value: "reported_elsewhere", label: "Reported it somewhere else" },
  { value: "unsure", label: "I’m not sure" },
] as const;

export type ReporterConcern = (typeof REPORTER_CONCERNS)[number]["value"];
export type ReporterAction = (typeof REPORTER_ACTIONS)[number]["value"];

export interface Finding {
  code: string;
  title: string;
  detail: string;
  source: string;
  kind: "review" | "info";
}

export interface EmailLink {
  url: string;
  host: string;
}

export interface Attachment {
  filename: string;
  content_type: string;
  size_bytes: number;
}

export interface ReportSummary {
  id: string;
  case_id: string;
  created_at: string;
  updated_at: string;
  reporter_name: string;
  reason: string;
  concerns?: ReporterConcern[];
  actions_taken?: ReporterAction[];
  filename: string;
  size_bytes: number;
  subject: string;
  from_name: string;
  from_address: string;
  reply_to: string;
  return_path: string;
  email_date: string;
  authentication_results: string;
  links: EmailLink[];
  attachments: Attachment[];
  findings: Finding[];
  status: ReportStatus;
  disposition: Disposition | null;
  assignee: string;
}

export interface ReportNote {
  id: string;
  created_at: string;
  author: string;
  body: string;
  visibility: string;
}

export interface ActivityEvent {
  id: string;
  created_at: string;
  actor: string;
  action: string;
}

export interface ReportDetail extends ReportSummary {
  body_text: string;
  notes: ReportNote[];
  events: ActivityEvent[];
  messages: CaseMessage[];
}

export interface CaseMessage {
  id: string;
  created_at: string;
  author: string;
  kind: "context_request" | "employee_reply";
  body: string;
}

export interface EmployeeReport {
  case_id: string;
  created_at: string;
  updated_at: string;
  subject: string;
  from_address: string;
  status: ReportStatus;
  disposition: Disposition | null;
  messages: CaseMessage[];
}

export interface ReportStatusReceipt {
  case_id: string;
  status: ReportStatus;
  disposition: Disposition | null;
  updated_at: string;
}
