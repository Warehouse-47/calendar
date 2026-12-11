/// <reference types="astro/client" />

interface ImportMetaEnv {
	readonly PUBLIC_SITE_URL?: string;
	readonly PUBLIC_GOOGLE_SHEET_CSV_URL?: string;
	readonly GOOGLE_SHEET_CSV_URL?: string;
	readonly PUBLIC_COLLABORATION_SHEET_URL?: string;
	readonly PUBLIC_INTEREST_APPS_SCRIPT_URL?: string;
	/** REST base for the D1 master (e.g. https://api.cloudflare.com/client/v4/accounts/<acct>/d1/database/<id>); build-time source for events. */
	readonly D1_REST_BASE?: string;
	readonly CLOUDFLARE_API_TOKEN?: string;
	/** Public base of the media bucket (https://pub-xxxx.r2.dev or custom domain) for r2:<key> flyer links. */
	readonly PUBLIC_R2_MEDIA_BASE?: string;
	readonly PUBLIC_STRATEGIC_COLLABORATION_DECK_URL?: string;
	readonly PUBLIC_RARE_CLUB_DECK_URL?: string;
	readonly PUBLIC_RARE_CLUB_WEBSITE_URL?: string;
	readonly PUBLIC_BARCODE_DECK_URL?: string;
	readonly PUBLIC_BARCODE_WEBSITE_URL?: string;
	readonly PUBLIC_IN_STORE_FASHION_LIFESTYLE_DECK_URL?: string;
	readonly PUBLIC_IN_STORE_AUTOMOBILE_DECK_URL?: string;
	readonly PUBLIC_IN_STORE_LUXURY_JEWELRY_DECK_URL?: string;
}

interface ImportMeta {
	readonly env: ImportMetaEnv;
}