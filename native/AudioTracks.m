#import <Foundation/Foundation.h>

// IINA 1.5.1 ships libmpv.2, without development headers. These declarations
// are the subset of mpv/client.h's stable C ABI used by this process.
typedef struct mpv_handle mpv_handle;
typedef struct mpv_event {
  int event_id, error;
  uint64_t reply_userdata;
  void *data;
} mpv_event;
extern mpv_handle *mpv_create(void);
extern int mpv_set_option_string(mpv_handle *, const char *, const char *);
extern int mpv_initialize(mpv_handle *);
extern int mpv_command(mpv_handle *, const char **);
extern mpv_event *mpv_wait_event(mpv_handle *, double);
extern const char *mpv_event_name(int);
extern char *mpv_get_property_string(mpv_handle *, const char *);
extern void mpv_free(void *);
extern void mpv_terminate_destroy(mpv_handle *);

static NSString *property(mpv_handle *mpv, NSString *key) {
  char *raw = mpv_get_property_string(mpv, key.UTF8String);
  if (!raw) return nil;
  NSString *value = [NSString stringWithUTF8String:raw];
  mpv_free(raw);
  return [value stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
}

static NSArray *audioTracks(mpv_handle *mpv) {
  NSString *count = property(mpv, @"track-list/count");
  if (!count) return nil;
  NSMutableArray *tracks = [NSMutableArray array];
  for (NSInteger i = 0; i < count.integerValue; i++) {
    NSString *prefix = [NSString stringWithFormat:@"track-list/%ld/", (long)i];
    if (![property(mpv, [prefix stringByAppendingString:@"type"]) isEqual:@"audio"] ||
        [property(mpv, [prefix stringByAppendingString:@"external"]) isEqual:@"yes"]) continue;
    NSString *title = property(mpv, [prefix stringByAppendingString:@"title"]);
    if (!title.length) title = property(mpv, [prefix stringByAppendingString:@"metadata/name"]);
    NSString *lang = property(mpv, [prefix stringByAppendingString:@"lang"]);
    [tracks addObject:@{@"title": title ?: @"", @"lang": lang ?: @""}];
  }
  return tracks;
}

static NSArray *inspectFile(mpv_handle *mpv, const char *path) {
  // Only demux the requested file. No user configuration, sidecars, watch
  // history, audio device or video window belongs to a metadata lookup.
  NSDictionary *options = @{@"config": @"no", @"load-scripts": @"no", @"autoload-files": @"no",
                            @"resume-playback": @"no", @"save-position-on-quit": @"no",
                            @"vo": @"null", @"ao": @"null", @"pause": @"yes"};
  for (NSString *key in options) {
    if (mpv_set_option_string(mpv, key.UTF8String, [options[key] UTF8String]) < 0) return nil;
  }
  if (mpv_initialize(mpv) < 0) return nil;
  const char *load[] = {"loadfile", path, NULL};
  if (mpv_command(mpv, load) < 0) return nil;
  NSProcessInfo *clock = NSProcessInfo.processInfo;
  double deadline = clock.systemUptime + 15;
  while (clock.systemUptime < deadline) {
    mpv_event *event = mpv_wait_event(mpv, MAX(0.0, deadline - clock.systemUptime));
    const char *name = mpv_event_name(event->event_id);
    if (!strcmp(name, "file-loaded")) return audioTracks(mpv);
    if (!strcmp(name, "end-file") || !strcmp(name, "shutdown")) break;
  }
  return nil;
}

static void writeReply(NSDictionary *result) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:NULL];
  NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  // IINA decodes exec callbacks independently. JSON \u escapes keep even a
  // split Cyrillic character (or surrogate pair) intact when JS joins chunks.
  for (NSUInteger i = 0; i < json.length; i++) {
    unichar c = [json characterAtIndex:i];
    if (c > 0x7e) fprintf(stdout, "\\u%04x", (unsigned)c);
    else fputc(c, stdout);
  }
  fputc('\n', stdout);
  fflush(stdout);
}

int main(int argc, const char **argv) {
  @autoreleasepool {
    mpv_handle *mpv = argc == 2 ? mpv_create() : NULL;
    NSArray *tracks = mpv ? inspectFile(mpv, argv[1]) : nil;
    NSDictionary *result = tracks ? @{@"tracks": tracks} : @{@"error": @"Не удалось прочитать метаданные файла."};
    writeReply(result);
    if (mpv) mpv_terminate_destroy(mpv);
    return tracks ? 0 : 1;
  }
}
