#!/usr/bin/env bash
# Copy the shared code into the Edge Function folder (the deploy bundles only supabase/functions/).
set -e
cd "$(dirname "$0")"
cp connectors.ts editor.ts yourblock.ts supabase/functions/_shared/
echo "copied connectors.ts, editor.ts and yourblock.ts to supabase/functions/_shared/"
