import { walk } from './factory'
import { blockVarRefs } from './refs'
import type { Block, WdProject } from './types'

// Очередь команд: сетевой обработчик копирует кадры, loop() читает и меняет состояние скетча.
export const WEB_COMMAND_MAX_BYTES = 512
export const HOLD_TIMEOUT_MS = 900

export const panelPasswordValid = (p: WdProject): boolean =>
  /^[\x21-\x7e]{8,63}$/.test(p.wifi.apPassword) && p.wifi.apPassword !== '12345678' && p.wifi.apPassword !== p.wifi.password

export function controlNeedsPassword(p: WdProject): boolean {
  let writable = false
  walk(p.blocks, (block) => {
    writable ||= block.type === 'wifisetup' || block.type === 'ota' ||
      (block.binding.kind === 'pin' && block.binding.direction === 'toPin') ||
      blockVarRefs(block).some((ref) => ref.fromUi)
  })
  return writable
}

export const padRelease = (block: Block): string => block.props.releaseValue || (block.props.padMode === 'joystick' ? '0,0' : 'stop')

export function decimalInt(text: string): number | null {
  if (!/^[+-]?\d+$/.test(text)) return null
  const value = Number(text)
  return value >= -2147483648 && value <= 2147483647 ? value : null
}

export function drivePins(p: WdProject): { open: number; close: number; pauseMs: number } | null {
  const drive = p.device.drive
  if (!drive || !Number.isInteger(drive.pauseMs) || drive.pauseMs < 500 || drive.pauseMs > 30000) return null
  type Output = { pin: number; invert: boolean }
  let open: Output | undefined, close: Output | undefined
  walk(p.blocks, (block) => {
    const b = block.binding
    if (block.type !== 'button' || block.props.action === 'send' || b.kind !== 'pin' || b.direction !== 'toPin' || b.mode !== 'digital') return
    if (block.id === drive.open) open = { pin: b.pin, invert: !!b.invert }
    if (block.id === drive.close) close = { pin: b.pin, invert: !!b.invert }
  })
  if (!open || !close || open.pin === close.pin) return null
  const outputs = [open, close]
  let agrees = true
  walk(p.blocks, ({ binding }) => {
    if (binding.kind !== 'pin') return
    const output = outputs.find((pin) => pin.pin === binding.pin)
    if (output && (binding.direction !== 'toPin' || binding.mode !== 'digital' || !!binding.invert !== output.invert)) agrees = false
  })
  return agrees ? { open: open.pin, close: close.pin, pauseMs: drive.pauseMs } : null
}

export const WEB_AUTH = String.raw`
static AsyncWebSocket wd_ws(WD_WS_PATH);
static bool wd_authenticated(AsyncWebServerRequest* request) {
  if (WD_AP_PASS[0] && request->authType() == AsyncAuthType::AUTH_BASIC && request->authenticate("avride", WD_AP_PASS, "AVR IDE")) return true;
  request->requestAuthentication("AVR IDE", false);
  return false;
}
static void wd_socketAccess(AsyncWebServerRequest* request, ArMiddlewareNext next) {
  const auto* origin = request->getHeader("Origin");
  const auto* host = request->getHeader("Host");
  if (!origin || !host || origin->value() != String("http://") + host->value()) {
    request->send(403);
    return;
  }
  if (wd_authenticated(request)) next();
}
`

export const WEB_WIFI = String.raw`
static bool wd_applyWifi(const String& msg) {
  JsonDocument doc;
  if (deserializeJson(doc, msg, DeserializationOption::NestingLimit(3))) return false;
  JsonString key = doc["k"].as<JsonString>();
  JsonArrayConst pair = doc["v"].as<JsonArrayConst>();
  JsonString s = pair[0].as<JsonString>(), p = pair[1].as<JsonString>();
  if (!key.c_str() || strlen(key.c_str()) != key.size() || pair.size() != 2 || !s.c_str() || !p.c_str() ||
      s.size() == 0 || s.size() > 32 || strlen(s.c_str()) != s.size() || p.size() > 63 ||
      (p.size() && p.size() < 8)) return false;
  for (size_t i = 0; i < s.size(); ++i) if ((uint8_t)s.c_str()[i] < 32 || s.c_str()[i] == 127) return false;
  for (size_t i = 0; i < p.size(); ++i) if ((uint8_t)p.c_str()[i] < 32 || (uint8_t)p.c_str()[i] > 126) return false;
  String ssid(s.c_str()), pass(p.c_str());
  if (ssid.length() != s.size() || pass.length() != p.size()) return false;
  WD_WIFI_TARGETS
  return false;
}
`

export const WEB_QUEUE = String.raw`
enum wd_Event : uint8_t { WD_CONNECT, WD_DISCONNECT, WD_COMMAND };
struct wd_Frame {
  wd_Event type;
  uint32_t client;
  uint32_t at;
  char body[WD_COMMAND_BYTES + 1];
};

// Сетевые события записывают кадры, а wdLoop() читает только опубликованные кадры.
static const uint8_t WD_QUEUE_SIZE = 8;
static wd_Frame wd_queue[WD_QUEUE_SIZE];
static std::atomic<uint8_t> wd_head(0), wd_tail(0);
#if defined(ESP32)
static std::atomic_flag wd_writer = ATOMIC_FLAG_INIT;
#endif

static bool wd_enqueue(wd_Event wd_type, uint32_t wd_client, const uint8_t* wd_data = nullptr, size_t wd_len = 0) {
#if defined(ESP32)
  // Отключение может прийти во время очистки клиентов из основного цикла.
  if (wd_writer.test_and_set(std::memory_order_acquire)) return false;
#endif
  uint8_t wd_headAt = wd_head.load(std::memory_order_relaxed);
  uint8_t wd_next = (wd_headAt + 1) % WD_QUEUE_SIZE;
  bool wd_space = wd_next != wd_tail.load(std::memory_order_acquire);
  if (wd_space) {
    wd_Frame& wd_frame = wd_queue[wd_headAt];
    wd_frame.type = wd_type;
    wd_frame.client = wd_client;
    wd_frame.at = millis();
    if (wd_len) memcpy(wd_frame.body, wd_data, wd_len);
    wd_frame.body[wd_len] = '\0';
    wd_head.store(wd_next, std::memory_order_release);
  }
#if defined(ESP32)
  wd_writer.clear(std::memory_order_release);
#endif
  return wd_space;
}

static unsigned long wd_sequence(const char* data, size_t len) {
  const char* end = data + len;
  const char* n = data;
  while (end - n > 4 && memcmp(n, "\"n\":", 4) != 0 && *n != '}') ++n;
  if (end - n <= 4 || *n == '}') return 0;
  n += 4;
  unsigned long seq = 0;
  while (n != end && *n >= '0' && *n <= '9') {
    if (seq > 429496729UL || (seq == 429496729UL && *n > '5')) return 0;
    seq = 10 * seq + (*n++ - '0');
  }
  return n != end && *n == ',' ? seq : 0;
}

static void wd_socketCapacity(AsyncWebServerRequest* request, ArMiddlewareNext next) {
  if (wd_ws.count() >= DEFAULT_MAX_WS_CLIENTS) { request->send(503); return; }
  next();
}

struct wd_Part { uint32_t client; size_t size; size_t total; uint8_t data[WD_COMMAND_BYTES]; };
static wd_Part wd_parts[DEFAULT_MAX_WS_CLIENTS];
#if defined(ESP32)
static portMUX_TYPE wd_partsLock = portMUX_INITIALIZER_UNLOCKED;
#endif
static size_t wd_assemble(uint32_t client, const AwsFrameInfo* info, const uint8_t* data, size_t len, uint8_t* result) {
  wd_Part* part = nullptr;
  wd_Part* freeSlot = nullptr;
  for (auto& slot : wd_parts) {
    if (slot.client == client) { part = &slot; break; }
    if (!slot.client && !freeSlot) freeSlot = &slot;
  }
  const size_t invalid = WD_COMMAND_BYTES + 1;
  if (!info || !info->final || info->opcode != WS_TEXT || !info->len || info->len > WD_COMMAND_BYTES ||
      !len || info->index > info->len || len > info->len - info->index || memchr(data, 0, len)) {
    if (part) part->client = 0;
    return invalid;
  }
  if (!info->index && info->len == len) {
    if (part) part->client = 0;
    memcpy(result, data, len);
    return len;
  }
  if (!info->index) {
    if (!part) part = freeSlot;
    if (!part) return invalid;
    part->client = client;
    part->size = 0;
    part->total = info->len;
  }
  if (!part || part->size != info->index || part->total != info->len) {
    if (part) part->client = 0;
    return invalid;
  }
  memcpy(part->data + part->size, data, len);
  part->size += len;
  if (part->size < part->total) return 0;
  memcpy(result, part->data, part->size);
  part->client = 0;
  return part->size;
}

static void wd_onEvent(AsyncWebSocket*, AsyncWebSocketClient* wd_client, AwsEventType wd_type, void* wd_arg, uint8_t* wd_data, size_t wd_len) {
  const uint32_t id = wd_client->id();
  if (wd_type == WS_EVT_CONNECT) {
    if (wd_ws.count() > DEFAULT_MAX_WS_CLIENTS || !wd_enqueue(WD_CONNECT, id)) { wd_client->close(); return; }
    wd_client->setCloseClientOnQueueFull(true);
  } else if (wd_type == WS_EVT_DISCONNECT) {
#if defined(ESP32)
    portENTER_CRITICAL(&wd_partsLock);
#endif
    for (auto& slot : wd_parts) if (slot.client == id) slot.client = 0;
#if defined(ESP32)
    portEXIT_CRITICAL(&wd_partsLock);
#endif
    wd_enqueue(WD_DISCONNECT, id);
  } else if (wd_type == WS_EVT_DATA) {
    uint8_t command[WD_COMMAND_BYTES];
#if defined(ESP32)
    portENTER_CRITICAL(&wd_partsLock);
#endif
    const size_t size = wd_assemble(id, (const AwsFrameInfo*)wd_arg, wd_data, wd_len, command);
#if defined(ESP32)
    portEXIT_CRITICAL(&wd_partsLock);
#endif
    if (size == 0) return;
    if (size > WD_COMMAND_BYTES) {
      wd_client->text("{\"t\":\"ack\",\"n\":0,\"ok\":false,\"e\":\"invalid\"}");
    } else if (!wd_enqueue(WD_COMMAND, id, command, size)) {
      char reply[80];
      snprintf(reply, sizeof(reply), "{\"t\":\"ack\",\"n\":%lu,\"ok\":false,\"e\":\"busy\"}",
        wd_sequence((const char*)command, size));
      wd_client->text(reply);
    }
  }
}

static void wd_ack(uint32_t wd_client, unsigned long wd_seq, bool wd_ok) {
  if (!wd_seq && wd_ok) return;
  String wd_reply = F("{\"t\":\"ack\",\"n\":");
  wd_reply += String(wd_seq);
  wd_reply += wd_ok ? F(",\"ok\":true}") : F(",\"ok\":false,\"e\":\"rejected\"}");
  wd_ws.text(wd_client, wd_reply);
}
`

export const WEB_LEASE = String.raw`
struct wd_Lease { uint32_t client = 0, at = 0; };
static bool wd_renew(wd_Lease& wd_lease, uint32_t wd_client, uint32_t wd_at, bool wd_on) {
  if (wd_lease.client && wd_client != wd_lease.client) return false;
  wd_lease.client = wd_on ? wd_client : 0;
  wd_lease.at = wd_at;
  return true;
}
static bool wd_expired(const wd_Lease& wd_lease, uint32_t wd_now, uint32_t wd_disconnected) {
  return wd_lease.client && (wd_lease.client == wd_disconnected ||
    wd_now - wd_lease.at >= WD_HOLD_TIMEOUT_MS || !wd_ws.hasClient(wd_lease.client));
}
`

// У таймера свой небольшой набор данных. Он снимает уровень с пина без String, сети и ожидания loop().
export const WEB_GPIO_WATCHDOG = String.raw`
struct wd_GpioLease { int pin, idle; uint32_t at; bool active; };
static wd_GpioLease wd_gpioLeases[] = { WD_GPIO_OUTPUTS };
static bool wd_watchdogReady = false;

#if defined(ESP32)
static portMUX_TYPE wd_watchdogLock = portMUX_INITIALIZER_UNLOCKED;
static void wd_lockGpio() { portENTER_CRITICAL(&wd_watchdogLock); }
static void wd_unlockGpio() { portEXIT_CRITICAL(&wd_watchdogLock); }
static void wd_level(int pin, int level) { gpio_set_level((gpio_num_t)pin, level == HIGH); }
#elif defined(ESP8266)
// Ticker и скетч на ESP8266 выполняются по очереди. В этих коротких операциях нет yield().
static void wd_lockGpio() {}
static void wd_unlockGpio() {}
static void wd_level(int pin, int level) { digitalWrite(pin, level); }
#else
static critical_section_t wd_watchdogLock;
static void wd_lockGpio() { critical_section_enter_blocking(&wd_watchdogLock); }
static void wd_unlockGpio() { critical_section_exit(&wd_watchdogLock); }
static void wd_level(int pin, int level) { gpio_put((uint)pin, level == HIGH); }
#endif

static void wd_gpioOff(wd_GpioLease& gpio) {
  if (!wd_watchdogReady) return;
  wd_lockGpio();
  wd_level(gpio.pin, gpio.idle);
  gpio.active = false;
  wd_unlockGpio();
}

static bool wd_gpioPulse(wd_GpioLease& gpio, uint32_t at, bool renewOnly = false) {
  if (!wd_watchdogReady) return false;
  wd_lockGpio();
  uint32_t now = millis();
  bool valid = now - at < WD_HOLD_TIMEOUT_MS &&
    (!renewOnly || (gpio.active && now - gpio.at < WD_HOLD_TIMEOUT_MS));
  if (valid) {
    gpio.at = at;
    gpio.active = true;
    wd_level(gpio.pin, gpio.idle == HIGH ? LOW : HIGH);
  }
  wd_unlockGpio();
  return valid;
}

static void wd_watchdogTick() {
  wd_lockGpio();
  uint32_t now = millis();
  for (auto& gpio : wd_gpioLeases) {
    if (gpio.active && now - gpio.at >= WD_HOLD_TIMEOUT_MS) {
      wd_level(gpio.pin, gpio.idle);
      gpio.active = false;
    }
  }
  wd_unlockGpio();
}

static void wd_startWatchdog() {
  if (wd_watchdogReady) return;
#if defined(ESP32)
  static esp_timer_handle_t timer = nullptr;
  esp_timer_create_args_t args{};
  args.callback = [](void*) { wd_watchdogTick(); };
  args.name = "avride-gpio";
  if (!timer && esp_timer_create(&args, &timer) != ESP_OK) return;
  wd_watchdogReady = esp_timer_start_periodic(timer, 10000) == ESP_OK;
#elif defined(ESP8266)
  static Ticker timer;
  timer.attach_ms(10, wd_watchdogTick);
  wd_watchdogReady = timer.active();
#else
  static repeating_timer_t timer;
  static bool initialized = false;
  if (!initialized) { critical_section_init(&wd_watchdogLock); initialized = true; }
  wd_watchdogReady = add_repeating_timer_ms(-10, [](repeating_timer_t*) { wd_watchdogTick(); return true; }, nullptr, &timer);
#endif
}
`

// Отправка снимка и применение команд выполняются в основном цикле.
export const WEB_DISPATCH = String.raw`
static void wd_dispatch() {
  // Ограничиваем объём работы за один проход, даже если клиенты шлют команды без пауз.
  for (uint8_t wd_i = 0; wd_i < WD_QUEUE_SIZE; wd_i++) {
    uint8_t wd_index = wd_tail.load(std::memory_order_relaxed);
    if (wd_index == wd_head.load(std::memory_order_acquire)) break;
    const wd_Frame wd_frame = wd_queue[wd_index];
    wd_tail.store((wd_index + 1) % WD_QUEUE_SIZE, std::memory_order_release);
    uint32_t wd_now = millis();
    if (wd_frame.type == WD_DISCONNECT) {
      wd_release(wd_now, wd_frame.client);
    } else if (wd_frame.type == WD_CONNECT) {
      if (wd_ws.hasClient(wd_frame.client)) wd_ws.text(wd_frame.client, wd_state());
    } else if (wd_ws.hasClient(wd_frame.client)) {
      String wd_message(wd_frame.body), wd_key, wd_value;
      bool wd_hold = wd_message.startsWith("{\"t\":\"hold\",");
      bool wd_pad = wd_message.startsWith("{\"t\":\"pad\",");
      bool wd_set = wd_message.startsWith("{\"t\":\"set\",");
      unsigned long wd_seq = wd_sequence(wd_message.c_str(), wd_message.length());
      bool wd_ok = wd_message.startsWith("{\"t\":\"wifi\",") ? WD_WIFI_APPLY :
        (wd_set || ((wd_hold || wd_pad) && wd_now - wd_frame.at < WD_HOLD_TIMEOUT_MS)) &&
        wd_parse(wd_message, wd_key, wd_value) && wd_apply(wd_key, wd_value, wd_frame.client, wd_frame.at, wd_hold || wd_pad, wd_pad);
      wd_ack(wd_frame.client, wd_seq, wd_ok);
    }
  }
  wd_release(millis(), 0);
}
`

// Переключение направления с паузой, в течение которой оба выхода выключены.
export const WEB_DRIVE = String.raw`
static wd_Lease wd_driveOwner;
static int8_t wd_driveWant = 0, wd_driveOn = 0;
static uint32_t wd_driveOffAt = 0;

static void wd_driveStop(uint32_t wd_now) {
  if (!wd_driveOn) return;
  wd_gpioOff(wd_gpioLeases[OPEN_SLOT]);
  wd_gpioOff(wd_gpioLeases[CLOSE_SLOT]);
  wd_out_OPEN = wd_out_CLOSE = 0;
  wd_send("gpioOPEN", false);
  wd_send("gpioCLOSE", false);
  wd_driveOn = 0;
  wd_driveOffAt = wd_now;
}

static bool wd_driveCommand(int8_t wd_direction, uint32_t wd_client, uint32_t wd_at, bool wd_on) {
  if (!wd_watchdogReady) return false;
  if (!wd_on && (wd_driveOwner.client != wd_client || wd_driveWant != wd_direction)) return false;
  if (wd_driveOwner.client && wd_driveOwner.client != wd_client) return false;
  if (wd_on && wd_driveOn == wd_direction && !wd_gpioPulse(wd_gpioLeases[wd_direction > 0 ? OPEN_SLOT : CLOSE_SLOT], wd_at, true)) {
    wd_driveStop(millis());
  }
  if (!wd_renew(wd_driveOwner, wd_client, wd_at, wd_on)) return false;
  if (!wd_on || wd_driveWant != wd_direction) wd_driveStop(millis());
  wd_driveWant = wd_on ? wd_direction : 0;
  return true;
}

static void wd_driveLoop(uint32_t wd_now, uint32_t wd_client) {
  if (wd_expired(wd_driveOwner, wd_now, wd_client)) {
    wd_driveOwner.client = 0;
    wd_driveWant = 0;
    wd_driveStop(wd_now);
  }
  if (!wd_driveWant || wd_driveOn || wd_now - wd_driveOffAt < PAUSEUL) return;
  if (!wd_gpioPulse(wd_gpioLeases[wd_driveWant > 0 ? OPEN_SLOT : CLOSE_SLOT], wd_driveOwner.at)) return;
  wd_driveOn = wd_driveWant;
  if (wd_driveOn > 0) { wd_out_OPEN = 1; wd_send("gpioOPEN", true); }
  else { wd_out_CLOSE = 1; wd_send("gpioCLOSE", true); }
}
`
