import { PRESETS } from "./core/presets.js";

export const SHELLS = ["bash", "zsh", "fish", "powershell"] as const;
export type Shell = (typeof SHELLS)[number];

const common = "--dir --home --help";
const profiled = "--profile " + common;
const commands = {
  profile: "list create " + common,
  init: "--yes --preset " + common,
  sync: "--dry-run --watch " + profiled,
  install: common,
  update: "--frozen " + common,
  diff: profiled,
  status: profiled,
  doctor: "--fix " + profiled,
  add: "mcp --command --args --env --force " + common,
  completion: SHELLS.join(" ") + " --help",
};
const root = Object.keys(commands).join(" ") + " --help --version";
const presets = PRESETS.join(" ");

export function completionScript(shell: Shell): string {
  const cases = Object.entries(commands).map(([name, words]) =>
    `      ${name}) choices='${words}' ;;`).join("\n");
  switch (shell) {
    case "bash":
      return `_dot_agents() {
  local choices='${root}'
  if (( COMP_CWORD > 1 )); then
    case "\${COMP_WORDS[1]}" in
${cases}
    esac
    if [[ "\${COMP_WORDS[COMP_CWORD-1]}" == --preset ]]; then choices='${presets}'; fi
  fi
  COMPREPLY=( $(compgen -W "$choices" -- "\${COMP_WORDS[COMP_CWORD]}") )
}
complete -F _dot_agents dot-agents dot-agents-cli`;
    case "zsh":
      return `#compdef dot-agents dot-agents-cli
_dot_agents() {
  local choices='${root}'
  if (( CURRENT > 2 )); then
    case "$words[2]" in
${cases}
    esac
    if [[ "$words[CURRENT-1]" == --preset ]]; then choices='${presets}'; fi
  fi
  compadd -- \${=choices}
}
compdef _dot_agents dot-agents dot-agents-cli`;
    case "fish":
      return [
        "for cmd in dot-agents dot-agents-cli",
        `  complete -c $cmd -f -n '__fish_use_subcommand' -a '${root}'`,
        ...Object.entries(commands).map(([name, words]) =>
          `  complete -c $cmd -f -n '__fish_seen_subcommand_from ${name}' -a '${words}'`),
        `  complete -c $cmd -f -n '__fish_seen_subcommand_from init' -l preset -xr -a '${presets}'`,
        "end",
      ].join("\n");
    case "powershell":
      return `Register-ArgumentCompleter -Native -CommandName dot-agents,dot-agents-cli -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $tokens = @($commandAst.CommandElements | Where-Object { $_.Extent.EndOffset -lt $cursorPosition })
  $choices = '${root}'
  if ($tokens.Count -gt 1) {
    $choices = switch ($tokens[1].Extent.Text) {
${Object.entries(commands).map(([name, words]) => `      '${name}' { '${words}' }`).join("\n")}
    }
    if ($tokens[-1].Extent.Text -eq '--preset') { $choices = '${presets}' }
  }
  $choices -split ' ' | Where-Object { $_ -and $_.StartsWith($wordToComplete) } | ForEach-Object {
    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
  }
}`;
  }
}
