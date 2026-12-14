export type Role = "USER" | "OPERATOR" | "OWNER";
export type User = { id: string; linuxdo_id: string; username: string; name: string; avatar: string; trust_level: number; role: Role; banned: boolean; };
export type Task = {
  id: string; title: string; description: string; kind: "STANDARD" | "LOTTERY"; state: "DRAFT" | "OPEN" | "PAUSED" | "CLOSED" | "COMPLETED" | "CANCELED";
  capacity: number; accepted: number; winners_count: number; min_trust: number; domains: string[];
  starts_at: string; ends_at: string; created_at: string; seed_commit: string; announcement: string;
  cancel_reason?: string; drawn_at?: string; candidate_count?: number; valid_count?: number; own_submission?: string; eligible_count?: number;
};
export type Submission = {
  id: string; user_id: string; task_id?: string; kind: "STANDARD" | "LOTTERY" | "PRIORITY";
  status: string; entry_status: string; host: string; note: string; assigned_to?: string;
  queued_at?: string; created_at: string; updated_at: string; completed_at?: string;
  task_title?: string; username?: string; name?: string; assigned_name?: string; order_status?: string; order_id?: string;
  distribution_status?: string; refund_status?: string; refund_review_stage?: string;
};
export type Settings = { site_name: string; announcement: string; priority_open: boolean; price_cents: number; priority_capacity: number; priority_used: number; domains: string[]; refund_hours: number; guest_preview: boolean; };
export type Bootstrap = {
  user: User | null; csrf: string; demo: boolean; oauth: boolean; payment: boolean; appUrl: string; settings: Settings;
  tasks: Task[]; submissions: Record<string, unknown>[]; orders: Record<string, unknown>[]; notifications: Record<string, unknown>[];
  stats: Record<string, number>; audit?: Record<string, unknown>[];
};
