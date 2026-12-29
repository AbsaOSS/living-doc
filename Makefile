# Quality-gate commands. CI (.github/workflows/python-quality.yml) runs these same targets, so local and CI never
# drift. Run `make qa` before opening a pull request. Dependencies stay on pip.

PYTHON ?= python3

.DEFAULT_GOAL := help
.PHONY: help all install lint format format-check security complexity types test test-integration coverage coverage-html audit audit-skill-lint qa

help: ## List the targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | sed 's/:.*## /\t/'

all: install ## Install the dev dependencies, then run every CI gate
	$(MAKE) qa

install: ## Install the pinned dev dependencies
	$(PYTHON) -m pip install -r requirements-dev.txt

lint: ## Ruff lint, including the security (S) and complexity (C90) rules
	$(PYTHON) -m ruff check .

format: ## Apply Ruff fixes, including import sorting, and format the code
	$(PYTHON) -m ruff check --fix --exit-zero .
	$(PYTHON) -m ruff format .

format-check: ## Check formatting without changing files
	$(PYTHON) -m ruff format --check .

security: ## Ruff security rules only (flake8-bandit S)
	$(PYTHON) -m ruff check --select S .

complexity: ## Ruff complexity rule only (mccabe C90)
	$(PYTHON) -m ruff check --select C90 .

types: ## Type-check with mypy (scope in pyproject.toml)
	$(PYTHON) -m mypy

test: ## Run the unit suites without coverage (the integration runner test takes minutes: make test-integration)
	$(PYTHON) -m pytest -q --ignore=tests/integration

test-integration: ## Run the local integration runner's configuration tests
	$(PYTHON) -m pytest -q tests/integration

coverage: ## Run the unit suites with coverage; fails below 80 percent
	$(PYTHON) -m pytest -q --ignore=tests/integration --cov --cov-report=term-missing

coverage-html: ## As coverage, plus an HTML report in htmlcov/
	$(PYTHON) -m pytest -q --ignore=tests/integration --cov --cov-report=term-missing --cov-report=html

audit: ## Audit the dev dependencies for known vulnerabilities (not part of qa: advisories change daily)
	$(PYTHON) -m pip_audit -r requirements-dev.txt

#197: Address review feedback on Python quality gates

- audit the skill-lint manifest on changes and in the weekly run
  (new `make audit-skill-lint`)
- report a failed install in python-audit.yml instead of failing the run
- make `all` run `qa` via recursive make so it starts after `install`
- enable subprocess and namespace-package coverage in pyproject.tomlaudit-skill-lint: ## Audit the skill-format validator pin (needs Python 3.11+, so not part of audit)
	$(PYTHON) -m pip_audit -r agentic/requirements-skill-lint.txt

qa: lint format-check types coverage ## Every blocking CI gate
