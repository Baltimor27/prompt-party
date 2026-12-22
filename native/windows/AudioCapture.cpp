// Windows SDK 10.0.22000 or newer. Only activate process-loopback, never the default endpoint.
#define NOMINMAX
#include <windows.h>
#include <mmreg.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <wrl.h>
#include <atomic>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>
#include <thread>

using namespace Microsoft::WRL;

static void check(HRESULT hr) {
    if (FAILED(hr)) throw hr;
}

struct App {
    DWORD pid;
    std::wstring name;
    FILETIME birth;
};
using Apps = std::map<std::wstring, App>;

// Include creation time so an old selection cannot silently bind to a reused process ID.
static BOOL CALLBACK window(HWND hwnd, LPARAM context) {
    if (!IsWindowVisible(hwnd) || GetWindow(hwnd, GW_OWNER) || !GetWindowTextLengthW(hwnd)) return TRUE;
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return TRUE;
    FILETIME birth{}, end{}, kernel{}, user{};
    wchar_t file[32768];
    DWORD size = ARRAYSIZE(file);
    const bool ok = QueryFullProcessImageNameW(process, 0, file, &size) &&
                    GetProcessTimes(process, &birth, &end, &kernel, &user);
    CloseHandle(process);
    if (ok) {
        const auto key = L"win-" + std::to_wstring(pid) + L"-" + std::to_wstring(birth.dwHighDateTime) +
                         L"-" + std::to_wstring(birth.dwLowDateTime);
        auto& apps = *reinterpret_cast<Apps*>(context);
        apps[key] = {pid, std::filesystem::path(file).stem().wstring() + L" (" + std::to_wstring(pid) + L")", birth};
    }
    return TRUE;
}

static void list(const Apps& apps) {
    std::printf("[");
    bool first = true;
    for (const auto& entry : apps) {
        std::printf("%s{\"id\":\"%ls\",\"name\":\"", first ? "" : ",", entry.first.c_str());
        for (auto c : entry.second.name) std::printf("\\u%04x", unsigned(c));
        std::printf("\"}");
        first = false;
    }
    std::printf("]\n");
}

class Activation : public RuntimeClass<RuntimeClassFlags<ClassicCom>,
        FtmBase, IActivateAudioInterfaceCompletionHandler> {
public:
    HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    HRESULT result = E_FAIL;
    ComPtr<IAudioClient> client;
    ~Activation() { if (done) CloseHandle(done); }

    STDMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation* operation) override {
        HRESULT activation = E_FAIL;
        ComPtr<IUnknown> object;
        result = operation->GetActivateResult(&activation, &object);
        if (SUCCEEDED(result)) result = activation;
        if (SUCCEEDED(result)) result = object ? object.As(&client) : E_POINTER;
        SetEvent(done);
        return S_OK;
    }
};

static ComPtr<IAudioClient> activate(DWORD pid) {
    AUDIOCLIENT_ACTIVATION_PARAMS parameters{};
    parameters.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    parameters.ProcessLoopbackParams.TargetProcessId = pid;
    parameters.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
    PROPVARIANT blob{};
    blob.vt = VT_BLOB;
    blob.blob.cbSize = sizeof(parameters);
    blob.blob.pBlobData = reinterpret_cast<BYTE*>(&parameters);
    auto callback = Make<Activation>();
    if (!callback || !callback->done) throw std::runtime_error("Cannot create activation event.");
    ComPtr<IActivateAudioInterfaceAsyncOperation> operation;
    check(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient),
                                     &blob, callback.Get(), &operation));
    if (WaitForSingleObject(callback->done, 12000) != WAIT_OBJECT_0)
        throw std::runtime_error("Application audio activation timed out.");
    check(callback->result);
    return callback->client;
}

static void record(const App& app, const wchar_t* path) {
    // Keep the process object alive until WASAPI is bound, and reject a reused PID.
    HANDLE target = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, app.pid);
    FILETIME birth{}, end{}, kernel{}, user{};
    if (!target || !GetProcessTimes(target, &birth, &end, &kernel, &user) ||
        CompareFileTime(&birth, &app.birth) != 0 || WaitForSingleObject(target, 0) != WAIT_TIMEOUT)
        throw std::runtime_error("Application changed. Refresh the list and select it again.");
    auto client = activate(app.pid);
    WAVEFORMATEX format{WAVE_FORMAT_PCM, 2, 44100, 176400, 4, 16, 0};
    check(client->Initialize(AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
        0, 0, &format, nullptr));
    ComPtr<IAudioCaptureClient> capture;
    check(client->GetService(IID_PPV_ARGS(&capture)));
    HANDLE samples = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    if (!samples) throw std::runtime_error("Cannot create sample event.");
    check(client->SetEventHandle(samples));

    std::ofstream wav;
    wav.exceptions(std::ios::badbit | std::ios::failbit);
    wav.open(std::filesystem::path(path), std::ios::binary);
    DWORD length = 0;
    auto header = [&] {
        const DWORD size = 36 + length;
        wav.seekp(0);
        wav.write("RIFF", 4).write(reinterpret_cast<const char*>(&size), 4).write("WAVEfmt \x10\0\0\0", 12);
        wav.write(reinterpret_cast<const char*>(&format), 16).write("data", 4);
        wav.write(reinterpret_cast<const char*>(&length), 4);
    };
    header();
    check(client->Start());
    static std::atomic<bool> stop{false};
    std::thread([] { std::getchar(); stop = true; }).detach();
    std::cout << "READY" << std::endl;
    bool heard = false;
    while (!stop) {
        const auto event = WaitForSingleObject(samples, 100);
        if (event == WAIT_TIMEOUT) continue;
        if (event != WAIT_OBJECT_0) throw std::runtime_error("Sample event failed.");
        UINT32 frames;
        while (!stop) {
            check(capture->GetNextPacketSize(&frames));
            if (!frames) break;
            BYTE* bytes = nullptr;
            DWORD flags;
            check(capture->GetBuffer(&bytes, &frames, &flags, nullptr, nullptr));
            const DWORD count = frames * format.nBlockAlign;
            if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
                wav.write(std::string(count, '\0').data(), count);
            } else {
                for (DWORD i = 0; i < count && !heard; ++i) heard = bytes[i] != 0;
                wav.write(reinterpret_cast<const char*>(bytes), count);
            }
            length += count;
            check(capture->ReleaseBuffer(frames));
        }
    }
    check(client->Stop());
    client.Reset();
    capture.Reset();
    CloseHandle(samples);
    CloseHandle(target);
    header();
    wav.close();
    if (!heard) throw std::runtime_error("No audio from this application. Check the source and try again.");
}

int wmain(int argc, wchar_t** argv) {
    try {
        Apps apps;
        EnumWindows(window, reinterpret_cast<LPARAM>(&apps));
        if (argc == 2 && std::wstring(argv[1]) == L"list") {
            list(apps);
            return 0;
        }
        if (argc != 4 || std::wstring(argv[1]) != L"record") throw std::runtime_error("Invalid arguments.");
        const auto found = apps.find(argv[2]);
        if (found == apps.end()) throw std::runtime_error("Refresh the application list and select a running process.");
        check(CoInitializeEx(nullptr, COINIT_MULTITHREADED));
        record(found->second, argv[3]);
        CoUninitialize();
        return 0;
    } catch (HRESULT error) {
        std::fprintf(stderr, "Windows process audio error 0x%08lx\n", static_cast<unsigned long>(error));
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
    }
    return 1;
}
