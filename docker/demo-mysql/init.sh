#!/bin/sh

case "$MYSQL_PASSWORD" in
  ''|*[!A-Za-z0-9_-]*)
    printf 'MYSQL_PASSWORD must be a non-empty URL-safe secret containing only letters, numbers, _ or -.\n' >&2
    exit 1
    ;;
esac

MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --user=root --database="$MYSQL_DATABASE" <<SQL
ALTER USER '${MYSQL_USER}'@'%' IDENTIFIED WITH mysql_native_password BY '${MYSQL_PASSWORD}';
SQL