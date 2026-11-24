-- Hold mpv at the real hook until the IINA adapter's JS callback returns.
local waiting
for _, name in ipairs({"on_load", "on_preloaded", "on_load_fail"}) do
    mp.add_hook(name, 5, function(hook)
        hook:defer()
        waiting = hook
        mp.commandv("script-message", "iina-hook", name)
    end)
end
mp.register_script_message("continue", function()
    waiting:cont()
    waiting = nil
end)
