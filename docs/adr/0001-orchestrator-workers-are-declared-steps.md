# Orchestrator workers are declared steps

An orchestrator controls only sessions of steps declared in the routine (or a `map` body); it never starts sessions the routine doesn't name. It decides when a worker runs and what it's told, not whether it exists. We chose this over letting orchestrators spawn ad hoc agents because everything the guardrails rely on is per declared step: pinning, budgets, the run log and the pre-run worst-case cost (the sum of every cap). An unbounded spawn would make that ceiling meaningless and leave sessions no condition or limit covers.

**Consequences:** a routine that needs a variable number of workers expresses it with `map` over a run-time list, which keeps the fan-out bounded and capped.
