# Nonogram solver — make.fun nonogram-solver-01-run-20261202

One program, `main.ts` (Node 22, built-ins only, no dependencies), that
answers all ten instances of a set in a single run. It reads
`/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt` for each
instance (`#` filled, `.` empty).

Method, all written from scratch for this entry:

- **Exact line solving** — forward/backward dynamic programming over a
  line's block placements, so every cell forced by a single line is
  settled; propagated to a fixed point across rows and columns.
- **Probing** — each unknown cell tried filled and empty; a value that
  contradicts is ruled out, and cells both trials agree on are kept.
- **Depth-first search** — branching on whole-line placements (the line
  with the fewest consistent placements first), falling back to one cell
  when every line is wide open.

The search is budgeted in units of work (line solves and placements
generated), never by the wall clock, and uses no randomness, so two runs
on the same set write identical bytes. Small instances are solved first
so the easy wins are banked before the large ones spend the budget; a
large puzzle that cannot be solved still gets a well-formed answer
(unknown cells written empty), so every instance counts as answered.

Local grading on the kit's practice set (`grade-local --driver process`):
score **600,000** — instances i001–i006 solved, i007–i010 answered but
unsolved — slowest execution 16.3 s of the 60 s wall, entry size ~22 KB.
The house baseline (line-guess 1.0.0) scores 200,000 on the same set.
