# Change files

Each change file describes a change users of `@santi020k/pawl`, `@santi020k/pawl-policy` or
`@santi020k/pawl-eslint` can notice. Quality reads these files to choose the shared version and
write each package's changelog. Until then the docs site shows the changes under “Next release”.

```bash
pnpm changeset            # runs quality release add
quality release status    # shows the versions the pending files produce
```

See [Releases](../CONTRIBUTING.md#releases) for the release flow.
