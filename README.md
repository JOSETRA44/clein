# androidctl: diagnóstico y rescate de móviles Android por ADB (CLI y servidor MCP)

[![CI](https://github.com/JOSETRA44/clein/actions/workflows/ci.yml/badge.svg)](https://github.com/JOSETRA44/clein/actions/workflows/ci.yml)

`androidctl` (este repositorio, `clein`) es una herramienta de línea de comandos escrita en TypeScript para **depurar, diagnosticar y administrar teléfonos Android desde el PC** a través de `adb` (Android Debug Bridge). Sirve para ver por qué se llena el almacenamiento, revisar la red y los permisos de las apps, leer el logcat, instalar o quitar apps, copiar archivos, hacer copias de seguridad cifradas y **controlar un móvil con la pantalla rota** (lectura del árbol de UI, toques por texto y scrcpy).

Está pensada para desarrolladores Android, técnicos de reparación y cualquier persona que ya use `adb` y quiera respuestas legibles en lugar de salidas en bruto. Incluye además un **servidor MCP** (Model Context Protocol) para que un asistente de IA pueda usar las mismas operaciones con confirmación explícita y registro de auditoría.

Trabaja con: Android SDK platform-tools (`adb`, `fastboot`), [scrcpy](https://github.com/Genymobile/scrcpy) para la réplica de pantalla y Node.js 22 o superior. Está escrita pensando en **Windows** (PowerShell, `winget`); en Linux y macOS encuentra `adb` y guarda sus datos en las carpetas habituales de cada sistema, sin configuración extra.

*In English:* androidctl is a TypeScript CLI and MCP server to debug, diagnose and manage Android phones over ADB from a PC (Windows first; Linux and macOS find adb on their own): storage, network, app permissions, logcat, files, encrypted backups and control of devices with a broken screen.

**Autor:** José Gabriel Huanaco Muñoz ([@JOSETRA44](https://github.com/JOSETRA44)), estudiante de Economía en la Universidad Nacional de San Agustín de Arequipa (UNSA).

## Requisitos

- Node.js 22 o superior.
- Android SDK platform-tools (`adb`). Se busca, por este orden: en `ANDROIDCTL_ADB_PATH`; en la carpeta `platform-tools` de `ANDROID_SDK_ROOT`, de `ANDROID_HOME` o del SDK por defecto de Android Studio (`%LOCALAPPDATA%\Android\Sdk` en Windows, `~/Library/Android/sdk` en macOS, `~/Android/Sdk` en Linux), la primera que lo tenga; y si no, en el `PATH` (así funciona el `adb` instalado con `apt`, Homebrew, `winget` o `scoop`). `fastboot` se busca igual.
- Opcional: scrcpy, para `androidctl mirror` (`winget install --exact Genymobile.scrcpy`).
- En el teléfono: depuración USB activada y autorizada para este PC.

## Instalación

```powershell
git clone https://github.com/JOSETRA44/clein.git
cd clein
npm ci
npm run build
npm link          # opcional: deja el comando `androidctl` disponible en la terminal
```

Sin `npm link`, usa `node dist/main/cli.js` en lugar de `androidctl` en los ejemplos.

## Inicio rápido

```powershell
androidctl doctor                 # diagnostica PC y conexión; cada problema con su «Fix:»
androidctl devices                # dispositivos conectados y qué se puede hacer con cada uno
androidctl report                 # informe de salud completo con puntuación
androidctl report salud.html      # el mismo informe en HTML (o .md)
androidctl storage analyze        # en qué se va el almacenamiento
```

Con un solo dispositivo conectado no hace falta `--device`. Las rutas se pueden sobrescribir con `ANDROIDCTL_ADB_PATH`, `ANDROIDCTL_FASTBOOT_PATH`, `ANDROIDCTL_SCRCPY_PATH` y `ANDROIDCTL_DATA_DIR`. Los datos propios (estado de los backups y registro de auditoría) van a `%LOCALAPPDATA%\androidctl` en Windows, `~/Library/Application Support/androidctl` en macOS y `$XDG_DATA_HOME/androidctl` (normalmente `~/.local/share/androidctl`) en Linux; si una versión anterior ya creó `~/AppData/Local/androidctl` en Linux o macOS, se sigue usando esa carpeta. Autocompletado: `androidctl completion powershell | Out-String | Invoke-Expression` (también hay `completion bash`).

## Comandos

| Área | Comandos |
|---|---|
| **Diagnóstico** | `devices` · `info` · `diagnose` · `monitor [--watch]` · `report [archivo.html\|.md]` · `screenshot [archivo.png]` · `doctor` |
| **Almacenamiento** | `storage analyze` · `storage largest [ruta]` · `storage trim-caches --yes` |
| **Red** | `net status [--watch]` (interfaces, gateway, señal Wi-Fi, DNS, DNS privado, VPN, apps escuchando en la red) · `net ping <host>` · `net wifi on\|off` |
| **ADB inalámbrico** | `wireless enable` (USB → Wi-Fi) · `wireless pair <host:puerto> <código>` · `wireless connect` · `wireless disconnect` · `wireless discover` (mDNS) |
| **Puertos** | `ports reverse 3000` (servidor de desarrollo del PC visible en el móvil) · `ports forward 9222 localabstract:chrome_devtools_remote` · `ports list` · `ports remove` |
| **Seguridad** | `perms audit` (apps por riesgo: permisos sensibles + accesibilidad, notificaciones, administrador, superposición…) · `perms show <pkg>` · `perms revoke\|grant <pkg> <permiso> --yes` · `audit` |
| **Apps y procesos** | `apps list\|info\|install\|uninstall\|restore\|launch\|stop\|clear` · `ps [--sort mem] [--watch]` |
| **Ficheros y logs** | `files ls\|pull\|push` (con progreso) · `logs [--min-level E] [--tag T] [--search txt] [--follow]` |
| **Shell** | `shell <comando…>` — los comandos de solo lectura se ejecutan directamente; los que cambian estado piden `--yes`; los que pueden borrar o inutilizar el dispositivo se rechazan siempre |
| **Sin pantalla** | `screen status\|wake\|stay-awake\|timeout\|record` · `ui dump [texto]` · `ui tap --text "Permitir"` · `ui wait --text …` · `input key\|tap\|swipe\|text` · `mirror` (scrcpy) · `reboot [recovery\|bootloader\|sideload] --yes` |
| **Backups** | `backup create\|status\|verify\|export` — AES-256-GCM por bloques, verificables |

Opciones globales: `-d/--device`, `--json`, `-w/--watch` (`--interval s`), `-f/--follow`, `-y/--yes`, `--no-color`, `--` (todo lo siguiente es posicional). `androidctl <grupo>` muestra la ayuda del grupo.

**Salida**: en terminal, colores, tablas y spinners (en stderr); redirigida, JSON (`{ success, data }`); `--follow`/`--watch` emiten NDJSON. `shell` se comporta como una shell: salida en bruto y el código de salida remoto, también redirigida o en una tubería (con `--json`, el sobre JSON y el mismo código de salida).

**`doctor`**: revisa Node.js, `adb` (si falta, si está pero no funciona, si es otro programa con ese nombre en el `PATH`, o si es anterior a platform-tools 30, sin `wireless pair`; Debian 12 trae la 29.0.6), `fastboot` y `scrcpy`, el servidor de adb, cada teléfono y su estado (autorizado, no autorizado, offline, sin permisos USB en Linux, en bootloader o recovery), la carpeta de datos, `ANDROIDCTL_POLICY` y la longitud de `ANDROIDCTL_BACKUP_SECRET`. Cada problema trae una línea `Fix:` con el arreglo concreto para tu sistema. Sale con `1` si algo impide trabajar con un teléfono (`ready: false` en `--json`) y con `0` si solo hay avisos. No cambia nada en el teléfono ni en el PC; solo ejecuta `adb version` y `adb devices` (que, como cualquier orden de adb, arranca el servidor de adb si no estaba en marcha).

**Códigos de salida**: `0` ok · `1` error · `2` entrada inválida · `3` no encontrado · `4` dispositivo no disponible · `5` integridad · `6` falta confirmación · `7` denegado por política.

## Dispositivos con la pantalla rota

Requisito: la depuración USB debe haber sido autorizada antes (adb no puede autorizarse sin pantalla).

1. `androidctl screen status` y `androidctl screen wake`.
2. `androidctl ui dump` lista lo que hay en pantalla (texto, id, coordenadas) aunque no se vea; `androidctl ui tap --text "Aceptar"` pulsa por texto.
3. `androidctl mirror` abre scrcpy para ver y controlar con ratón y teclado (`winget install --exact Genymobile.scrcpy`). Con `--otg`, scrcpy actúa como teclado/ratón USB.
4. Un bloqueo seguro (PIN, patrón, huella) lo desbloquea su propietario, por ejemplo a través de `mirror`; androidctl no introduce credenciales de desbloqueo.
5. Después: `backup create` para rescatar los datos.

## Copias de seguridad

```powershell
$env:ANDROIDCTL_BACKUP_SECRET = '<frase larga, mínimo 12 caracteres>'
androidctl backup create                       # copia /sdcard en ./backups (cifrada, por bloques)
androidctl backup verify backups\<id>.androidbackup.manifest.json
androidctl backup export backups\<id>.androidbackup.manifest.json rescate.tar
```

- `backup create --source <ruta>` copia cualquier carpeta o archivo del teléfono (por defecto `/sdcard`, el almacenamiento compartido: fotos, vídeos, descargas, documentos). Los datos privados de las apps no son accesibles por ADB sin root.
- Si la ruta es un enlace, como `/sdcard` (que apunta a `/storage/emulated/0`), se copia la carpeta real. Dentro del `.tar` exportado aparece con el nombre de esa carpeta: `0/DCIM/…`, `0/Download/…`.
- Los archivos que el teléfono no deja leer no detienen la copia: el backup se guarda marcado como incompleto (`complete: false`) y con la lista de avisos.
- `verify` descifra y comprueba cada bloque; hazlo antes de dar una copia por buena. `export` solo escribe el `.tar` si todo cuadra y nunca sobrescribe un archivo existente.

## Seguridad

- **Confirmación**: toda operación que cambia el teléfono exige `--yes` (CLI) o `confirm: true` (MCP): instalar, parar, abrir o reactivar apps, pulsar teclas o tocar la pantalla (`input …`, `ui tap`), despertar la pantalla, cambiar su tiempo de apagado o el modo «siempre encendida», Wi-Fi, `wireless enable`, `files push`, permisos, cachés, desinstalar, borrar datos y reiniciar. `shell` la pide solo para lo que no es de lectura. No la piden las operaciones que no cambian el teléfono: capturas y grabaciones de pantalla, `files pull`, `backup create`/`export`, `wireless pair`/`connect`/`disconnect`, `ports …` y `mirror` (la lista y su motivo están en `PHONE_UNCHANGED`, en `src/presentation/catalog.ts`). Un test obliga a clasificar cada operación nueva.
- **Política**: `ANDROIDCTL_POLICY=read-only` (o `androidctl-mcp --read-only`) rechaza cualquier escritura; en MCP las herramientas de escritura ni siquiera se anuncian. Un valor que no sea `standard` ni `read-only` (por ejemplo, la errata `readonly`) se trata como `read-only` y se avisa al arrancar, para que un error al escribirlo nunca abra la puerta a escrituras.
- **Auditoría**: cada operación que cambia estado (también las denegadas) se añade a `audit.jsonl` en la carpeta de datos (`%LOCALAPPDATA%\androidctl` en Windows) con los secretos redactados; consúltalo con `androidctl audit`. El texto que se teclea con `input text` (puede ser una contraseña) tampoco se guarda: queda como `[redacted]`.
- **Shell**: cada línea se analiza como lo haría `sh` (comillas, escapes, `;`, `|`, `&&`, redirecciones, sustitución de comandos y variables sin comillas) y cada comando de la lista de solo lectura se revisa con sus argumentos: `logcat -c`, `find -delete`, `sed -i`, `awk 'BEGIN{system(…)}'`, `sed '1w/ruta'`, `ip l s wlan0 down`, `env <comando>` o `dumpsys battery set` piden confirmación. Las opciones largas abreviadas (`logcat --cl`) cuentan como la opción completa y un comodín sin comillas que podría expandirse a una opción (`find … -[d]elete`, `logcat *:E`) pide confirmación: entrecomíllalo. Ante la duda, pide `--yes`. `rm -r` sobre `/` se rechaza en cualquier forma (`/`, `//`, `/..`, `/*`…), también dentro de `sh -c`. Límite de salida de 256 KB y tiempo máximo de 600 s.
- **Secretos**: el código de emparejamiento inalámbrico se pasa por stdin (no aparece en la lista de procesos); los secretos de backup se leen de `ANDROIDCTL_BACKUP_SECRET`.
- **MCP HTTP**: solo loopback, token Bearer obligatorio (comparación en tiempo constante), validación de `Host` y `Origin` contra DNS rebinding, cuerpo máximo de 4 MB, modo sin estado.

## MCP

```jsonc
// stdio
{ "mcpServers": { "androidctl": { "command": "node", "args": ["C:/ruta/clein/dist/main/mcp.js"] } } }
```

```powershell
# Streamable HTTP para varios clientes locales
$env:ANDROIDCTL_MCP_TOKEN = '<token largo>'
node dist/main/mcp.js --http --port 8765 [--read-only]
# endpoint: http://127.0.0.1:8765/mcp  ·  cabecera: Authorization: Bearer <token>
```

Expone todas las operaciones del catálogo como herramientas con esquemas zod y anotaciones `readOnlyHint`/`destructiveHint`; **resources** (`androidctl://devices`, `androidctl://audit`, `androidctl://device/{id}/report`) y **prompts** guiados (`storage_cleanup`, `broken_screen_rescue`, `security_audit`).

## Skill para agentes

`skills/android-device-recovery/SKILL.md` dirige a un agente de IA por intención (no se detecta el teléfono, almacenamiento lleno, copia de seguridad, pantalla rota, seguridad…) y empieza por `doctor` cuando algo falla. Lleva un contrato numerado (por ejemplo: nada cambia el teléfono sin confirmación). `test/skill-contract.test.ts` comprueba que cada herramienta, comando, flag, variable y código de error que cita existe, y que cada regla se cumple en el código.

## Arquitectura

Clean Architecture; las dependencias solo apuntan hacia dentro y `test/architecture.test.ts` lo hace cumplir.

```
src/
  domain/          Reglas puras: dispositivos, jobs, backups, almacenamiento, vitales, red, riesgo de permisos,
                   política de shell, selectores de UI, health score, errores tipados
  application/     Casos de uso + puertos segregados por capacidad (StorageProbe, NetworkProbe, PermissionProbe,
                   ProcessProbe, ShellRunner, DeviceInput, UiInspector, ScreenControl, MirrorLauncher, AuditLog…)
  infrastructure/  Adaptadores: adb (parsers puros + probes), scrcpy, crypto de Node, ficheros, auditoría, configuración
  presentation/
    catalog.ts       Fuente única de cada operación (esquema, seguridad, handler)
    executor.ts      Puerta común: política → caso de uso → auditoría
    cli/             CLI, vistas, informes HTML/Markdown, autocompletado
    mcp/             Servidor MCP (tools, resources, prompts) y transporte HTTP
  main/            Composition root y puntos de entrada
```

### Extender

- **Nueva operación**: caso de uso → entrada en `presentation/catalog.ts` (+ vista opcional). Aparece en CLI, ayuda, autocompletado y MCP, y pasa por la misma política y auditoría.
- **Nuevo transporte** (MTP, root, agente en el dispositivo): implementa los puertos que soporte y cámbialo en `main/container.ts`.
- **Nuevas reglas**: umbrales y diagnósticos en `domain/`, probados sin dispositivo.

## Desarrollo y pruebas

```powershell
npm run check     # typecheck (src y test) + todos los tests
npm run build     # compila a dist/
npm run smoke     # tras build: arranca la CLI y el servidor MCP compilados (sin dispositivo)
```

Los tests usan dobles de prueba: no necesitan un teléfono ni `adb`, y no tocan ningún dispositivo. La integración continua ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) ejecuta lo mismo en cada push y pull request, en Windows y Linux con Node.js 22 y 24, y revisa las dependencias con `npm audit`.

## Telegram

Telegram requiere una cuenta de usuario MTProto con `TELEGRAM_API_ID` y `TELEGRAM_API_HASH`; un token de bot no se guarda ni se usa para acceder a Mensajes guardados. El proveedor está definido (`BackupProvider`) pero aún no conectado a ningún caso de uso.
