# Wspólne dla backup.sh i restore-drill.sh: zapis przebiegu do bazy (tabela MaintenanceRun),
# żeby operator widział w Ustawieniach stan kopii i próby odtworzenia (rozdz. 21).
# Zapis jest pomocniczy: jego błąd nie zmienia wyniku kopii ani próby.
# Zmienna do testów lokalnych: RECORD_SQL_CMD (polecenie czytające SQL ze stdin).
# Wymaga MT_ROOT (katalog instalacji z docker-compose.yml i .env).
mt_envval() { [ -f "$MT_ROOT/.env" ] || return 0; sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" "$MT_ROOT/.env" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }
MT_DB_USER="${POSTGRES_USER:-$(mt_envval POSTGRES_USER)}"; MT_DB_USER="${MT_DB_USER:-iobrady}"
MT_DB_NAME="${POSTGRES_DB:-$(mt_envval POSTGRES_DB)}"; MT_DB_NAME="${MT_DB_NAME:-iobrady}"
RECORD_SQL_CMD="${RECORD_SQL_CMD:-docker compose exec -T db psql -q -v ON_ERROR_STOP=1 -U $MT_DB_USER $MT_DB_NAME}"
MT_RECORDED=0
# $1 - BACKUP | RESTORE_DRILL, $2 - true | false, $3 - opis (krótki tekst bez danych wrażliwych)
record_run() {
  d=$(printf '%s' "$3" | tr -d '\000-\037' | cut -c1-500 | sed "s/'/''/g")
  printf "INSERT INTO \"MaintenanceRun\" (id, kind, ok, detail, \"createdAt\") VALUES ('mr' || md5(random()::text || clock_timestamp()::text), '%s', %s, '%s', now());\n" "$1" "$2" "$d" \
    | (cd "$MT_ROOT" && sh -c "$RECORD_SQL_CMD") > /dev/null 2>&1 || echo "Uwaga: nie zapisano przebiegu w bazie aplikacji (stan w Ustawieniach może być nieaktualny)." >&2
  MT_RECORDED=1
}
