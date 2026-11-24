/* IPC fixture using the same libmpv as IINA, without starting the app. */
#include <stdio.h>
#include <string.h>

typedef struct mpv_handle mpv_handle;
typedef struct mpv_event { int event_id; } mpv_event;
extern mpv_handle *mpv_create(void);
extern int mpv_set_option_string(mpv_handle *, const char *, const char *);
extern int mpv_initialize(mpv_handle *);
extern mpv_event *mpv_wait_event(mpv_handle *, double);
extern void mpv_terminate_destroy(mpv_handle *);

int main(int argc, char **argv) {
  mpv_handle *mpv = mpv_create();
  if (!mpv) return 1;
  int status = 1;
  for (int i = 1; i < argc; i++) {
    char *key = argv[i] + 2; // Fixture passes only --key, --no-key or --key=value.
    char *value = strchr(key, '=');
    if (value) {
      *value++ = '\0';
    } else if (strncmp(key, "no-", 3) == 0) {
      key += 3;
      value = "no";
    } else {
      value = "yes";
    }
    const char *option = strcmp(key, "script") == 0 ? "scripts" : key;
    if (mpv_set_option_string(mpv, option, value) < 0) {
      fprintf(stderr, "libmpv rejected %s=%s\n", key, value);
      goto done;
    }
  }
  if (mpv_initialize(mpv) < 0) goto done;
  while (mpv_wait_event(mpv, -1)->event_id != 1) {} // MPV_EVENT_SHUTDOWN
  status = 0;
done:
  mpv_terminate_destroy(mpv);
  return status;
}
