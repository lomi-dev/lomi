function __lomi_preexec --on-event fish_preexec
  printf '\e]133;C\a'
end

function __lomi_postexec --on-event fish_postexec
  set -l exit_code $status
  printf '\e]133;D;%s\a' $exit_code
end

functions --copy fish_prompt __lomi_user_prompt
function fish_prompt
  # Run the user's prompt first: every command here resets $status and $pipestatus.
  set -l prompt (__lomi_user_prompt | string collect --no-trim-newlines)
  printf '\e]7;file://localhost%s\a\e]133;A\a' (string escape --style=url -- $PWD | string replace -a '%2F' '/')
  printf '%s\e]133;B\a' $prompt
end
