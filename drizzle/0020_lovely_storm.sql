CREATE INDEX "comments_parent_idx" ON "comments" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "comments_user_idx" ON "comments" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "follows_following_idx" ON "follows" USING btree ("following_id");--> statement-breakpoint
CREATE INDEX "handle_redirects_profile_idx" ON "handle_redirects" USING btree ("profile_id");--> statement-breakpoint
CREATE INDEX "product_saves_product_idx" ON "product_saves" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "products_created_by_idx" ON "products" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "reports_reporter_idx" ON "reports" USING btree ("reporter_id");--> statement-breakpoint
CREATE INDEX "reports_target_idx" ON "reports" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "saves_list_idx" ON "saves" USING btree ("list_id");--> statement-breakpoint
CREATE INDEX "votes_target_idx" ON "votes" USING btree ("target_type","target_id");--> statement-breakpoint

-- Close the public API to our tables (security review, Dec 2026) — hand-written from here on.
--
-- Supabase publishes every table in `public` over a REST API, reachable by anyone with the public key
-- that ships in our JavaScript. RLS filters ROWS there, not columns or business rules, and Supabase
-- grants the API roles ALL privileges by default. In practice `profiles_own_update` let any signed-in
-- user set is_admin = true on their own row, and the other write policies let a client skip everything
-- our routes enforce: verified accounts, rate limits, length caps, moderation.
--
-- The app never uses that API for data. The browser client only does auth, and every read and write
-- goes through our server as the `postgres` role, which this does not touch. So the public roles get
-- no privileges at all. RLS and its policies stay on as a second barrier.
--
-- If a client ever needs direct table access, grant exactly the columns and verbs it needs, never ALL.
DROP POLICY IF EXISTS "profiles_own_update" ON "profiles";--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
