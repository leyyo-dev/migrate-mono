# Changelog

## 2.0.37 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.36 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.35 (2026-12-26)

migrate: sqlSplitter.mask takes literals and comments out of a statement for a log line (nvl-1046, migrate-t49)

## 2.0.34 (2026-12-25)

migrate: a version applied under another name is warned about

## 2.0.32 (2026-12-24)

createStartRuns: an optional source that is down at start stops nothing, its steps run on its return (record-39)

## 2.0.31 (2026-12-24)

createStartRuns: the late pass of a migrate host, for sources attached after it in the bootstrap (record-39)

## 2.0.30 (2026-12-18)

migrate: warn at start when the history has steps the code does not (migrate-29)

## 2.0.29 (2026-12-16)

Splitter: Firebird PSQL modules and isql SET TERM

## 2.0.28 (2026-12-16)

Publish a seed scope while seeds run

## 2.0.27 (2026-12-16)

A dry run of the migrate tasks lists the pending steps and applies nothing (migrate-27)

## 2.0.26 (2026-12-16)

Step books register their reset with testResets (migrate-1)

## 2.0.25 (2026-12-11)

migrate: follow core

## 2.0.24 (2026-12-07)

Depend on the stable lock 2.0

## 2.0.23 (2026-12-03)

Log a failing step with its version, name and file
