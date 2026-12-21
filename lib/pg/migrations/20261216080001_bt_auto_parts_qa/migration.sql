ALTER TABLE public.register_session_closings ADD COLUMN core_deposits_in numeric(19,4) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE public.register_session_closings ADD COLUMN core_deposits_out numeric(19,4) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE public.service_reminders ADD COLUMN attempts integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE public.service_reminders ADD COLUMN last_attempt_on date;
--> statement-breakpoint
CREATE INDEX core_deposit_events_session_idx ON public.core_deposit_events (register_session_id) WHERE register_session_id is not null;
