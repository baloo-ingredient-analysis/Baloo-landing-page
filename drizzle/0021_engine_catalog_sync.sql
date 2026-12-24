CREATE TABLE "engine_products" (
	"variant_id" text PRIMARY KEY NOT NULL,
	"product_id" uuid,
	"imported" boolean DEFAULT false NOT NULL,
	"barcodes" text[] DEFAULT '{}' NOT NULL,
	"display_name" text,
	"brand" text,
	"ingredient_source" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"changed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "engine_sync_state" (
	"id" text PRIMARY KEY NOT NULL,
	"cursor" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "engine_products" ADD CONSTRAINT "engine_products_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "engine_products_status_idx" ON "engine_products" USING btree ("status","attempts","changed_at");--> statement-breakpoint
CREATE INDEX "engine_products_product_idx" ON "engine_products" USING btree ("product_id");--> statement-breakpoint
-- Server-only tables: RLS on with no policy, on top of the revoked grants (see 0020).
ALTER TABLE "engine_products" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "engine_sync_state" ENABLE ROW LEVEL SECURITY;
