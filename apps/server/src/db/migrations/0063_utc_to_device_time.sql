-- Sign-up stored the Worker's own timezone (UTC), never the user's choice: make those Device time ('').
UPDATE "mail0_user_settings" SET "settings" = jsonb_set("settings", '{timezone}', '""') WHERE "settings"->>'timezone' = 'UTC';
