#!/bin/bash
# Starts the local test PostgREST against the same database the other test scripts use.
#   PGPORT    the test Postgres port (default 54329); PostgREST connects there, never to a hard-coded port
#   RESTPORT  the port PostgREST serves on (default 54330); the HTTP tests read the same variable
#   POSTGREST the PostgREST program (default: the one in this test bed)
here="$(cd "$(dirname "$0")" && pwd)"
export PGRST_DB_URI="postgres://authenticator@localhost:${PGPORT:-54329}/cookbook"
export PGRST_SERVER_PORT="${RESTPORT:-54330}"
exec "${POSTGREST:-/home/claude/bed/postgrest}" "$here/postgrest.conf"
