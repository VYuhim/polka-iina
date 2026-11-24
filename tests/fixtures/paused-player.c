// Observe an independent libmpv playback, without opening the installed IINA.
#include <stdio.h>
#include <string.h>

typedef struct mpv_handle mpv_handle;
typedef struct mpv_event { int event_id; } mpv_event;
extern mpv_handle *mpv_create(void);
extern int mpv_set_option_string(mpv_handle *, const char *, const char *);
extern int mpv_initialize(mpv_handle *);
extern int mpv_command(mpv_handle *, const char **);
extern mpv_event *mpv_wait_event(mpv_handle *, double);
extern const char *mpv_event_name(int);
extern char *mpv_get_property_string(mpv_handle *, const char *);
extern void mpv_free(void *);
extern void mpv_terminate_destroy(mpv_handle *);

static void sample(mpv_handle *mpv) {
  char *path = mpv_get_property_string(mpv, "path");
  char *pause = mpv_get_property_string(mpv, "pause");
  char *position = mpv_get_property_string(mpv, "time-pos");
  printf("%s\t%s\t%s\n", path ? path : "", pause ? pause : "", position ? position : "");
  fflush(stdout);
  mpv_free(path);
  mpv_free(pause);
  mpv_free(position);
}

int main(int argc, const char **argv) {
  mpv_handle *mpv = argc == 2 ? mpv_create() : NULL;
  if (!mpv) return 1;
  const char *options[][2] = {
    {"config", "no"}, {"load-scripts", "no"}, {"vo", "null"}, {"ao", "null"},
    {"pause", "yes"}, {"resume-playback", "no"}, {"start", "2"}, {"hr-seek", "yes"},
  };
  for (size_t i = 0; i < sizeof(options) / sizeof(options[0]); i++)
    if (mpv_set_option_string(mpv, options[i][0], options[i][1]) < 0) return 1;
  if (mpv_initialize(mpv) < 0) return 1;
  const char *load[] = {"loadfile", argv[1], NULL};
  if (mpv_command(mpv, load) < 0) return 1;
  for (;;) {
    const char *event = mpv_event_name(mpv_wait_event(mpv, 10)->event_id);
    if (!strcmp(event, "playback-restart")) break;
    if (!strcmp(event, "none") || !strcmp(event, "end-file") || !strcmp(event, "shutdown")) return 1;
  }
  sample(mpv);
  char line[16];
  while (fgets(line, sizeof(line), stdin)) sample(mpv);
  mpv_terminate_destroy(mpv);
  return 0;
}
