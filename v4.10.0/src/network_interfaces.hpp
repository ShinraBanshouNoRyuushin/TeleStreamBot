#pragma once

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <sstream>
#include <string>
#include <vector>

#include "json.hpp"

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#else
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <sys/socket.h>
#endif

namespace tsb {

using json = nlohmann::json;

struct NetworkInterfaceInfo {
    std::string id;           // Stable key (Windows AdapterName GUID or Linux ifname)
    std::string name;         // Friendly display name (e.g. "Wi-Fi", "Ethernet", "eth0")
    std::string description;  // Hardware/driver description
    std::string type;         // "Wi-Fi", "Ethernet", "VPN/Tunnel", "Loopback", "Other"
    std::string ipv4;         // Primary IPv4 address if available
    std::string ipv6;         // Primary IPv6 address if available
    std::string mac;          // Formatted MAC address
    uint32_t if_index = 0;    // OS Interface index (for IP_UNICAST_IF)
    uint64_t speed_mbps = 0;  // Link speed in Mbps
    bool is_up = false;
    bool is_loopback = false;

    json to_json() const {
        return json{
            {"id", id},
            {"name", name},
            {"description", description},
            {"type", type},
            {"ipv4", ipv4},
            {"ipv6", ipv6},
            {"mac", mac},
            {"if_index", if_index},
            {"speed_mbps", speed_mbps},
            {"is_up", is_up},
            {"is_loopback", is_loopback}
        };
    }
};

struct NetworkRoutingConfig {
    std::vector<std::string> priority_order; // Ordered list of interface names/IDs
    std::string upload_interface;            // "auto" or specific interface name/ID (ONLY UPLOADS)
    std::string download_interface;          // "auto" or specific interface name/ID (ONLY DOWNLOADS)
    std::string general_interface;           // "auto" or specific interface name/ID (General/Control)
};

inline std::vector<std::string> split_csv_list(const std::string& csv) {
    std::vector<std::string> out;
    std::string cur;
    for (char c : csv) {
        if (c == ',') {
            size_t a = cur.find_first_not_of(" \t\r\n");
            size_t b = cur.find_last_not_of(" \t\r\n");
            if (a != std::string::npos) out.push_back(cur.substr(a, b - a + 1));
            cur.clear();
        } else {
            cur.push_back(c);
        }
    }
    size_t a = cur.find_first_not_of(" \t\r\n");
    size_t b = cur.find_last_not_of(" \t\r\n");
    if (a != std::string::npos) out.push_back(cur.substr(a, b - a + 1));
    return out;
}

inline std::string join_csv_list(const std::vector<std::string>& items) {
    std::string out;
    for (size_t i = 0; i < items.size(); ++i) {
        if (i > 0) out += ",";
        out += items[i];
    }
    return out;
}

#ifdef _WIN32
inline std::string wide_to_utf8_net(const wchar_t* ws) {
    if (!ws || !*ws) return {};
    int needed = WideCharToMultiByte(CP_UTF8, 0, ws, -1, nullptr, 0, nullptr, nullptr);
    if (needed <= 1) return {};
    std::string out(static_cast<size_t>(needed - 1), '\0');
    WideCharToMultiByte(CP_UTF8, 0, ws, -1, out.data(), needed, nullptr, nullptr);
    return out;
}
#endif

inline std::vector<NetworkInterfaceInfo> scan_network_interfaces() {
    std::vector<NetworkInterfaceInfo> list;
#ifdef _WIN32
    ULONG buf_len = 32768;
    std::vector<uint8_t> buf(buf_len);
    DWORD ret = ERROR_BUFFER_OVERFLOW;
    for (int tries = 0; tries < 4 && ret == ERROR_BUFFER_OVERFLOW; ++tries) {
        buf.resize(buf_len);
        ret = GetAdaptersAddresses(
            AF_UNSPEC,
            GAA_FLAG_INCLUDE_PREFIX | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST,
            nullptr,
            reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buf.data()),
            &buf_len
        );
    }
    if (ret == NO_ERROR) {
        for (auto* a = reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buf.data()); a != nullptr; a = a->Next) {
            NetworkInterfaceInfo info;
            info.id = a->AdapterName ? std::string(a->AdapterName) : ("if_" + std::to_string(a->IfIndex));
            info.name = wide_to_utf8_net(a->FriendlyName);
            if (info.name.empty()) info.name = info.id;
            info.description = wide_to_utf8_net(a->Description);
            info.if_index = static_cast<uint32_t>(a->IfIndex);
            info.is_up = (a->OperStatus == IfOperStatusUp);
            info.is_loopback = (a->IfType == IF_TYPE_SOFTWARE_LOOPBACK);
            if (a->TransmitLinkSpeed > 0 && a->TransmitLinkSpeed != UINT64_MAX) {
                info.speed_mbps = a->TransmitLinkSpeed / 1000000ULL;
            }
            if (a->IfType == IF_TYPE_IEEE80211) info.type = "Wi-Fi";
            else if (a->IfType == IF_TYPE_ETHERNET_CSMACD) info.type = "Ethernet";
            else if (a->IfType == IF_TYPE_TUNNEL || a->IfType == IF_TYPE_PROP_VIRTUAL) info.type = "VPN/Tunnel";
            else if (a->IfType == IF_TYPE_SOFTWARE_LOOPBACK) info.type = "Loopback";
            else info.type = "Other";

            if (a->PhysicalAddressLength > 0 && a->PhysicalAddressLength <= 8) {
                char macbuf[32];
                std::string m;
                for (ULONG i = 0; i < a->PhysicalAddressLength; ++i) {
                    if (i > 0) m += ":";
                    std::snprintf(macbuf, sizeof(macbuf), "%02X", a->PhysicalAddress[i]);
                    m += macbuf;
                }
                info.mac = m;
            }
            for (auto* ua = a->FirstUnicastAddress; ua != nullptr; ua = ua->Next) {
                if (!ua->Address.lpSockaddr) continue;
                int fam = ua->Address.lpSockaddr->sa_family;
                char ipbuf[INET6_ADDRSTRLEN] = {};
                if (fam == AF_INET && info.ipv4.empty()) {
                    auto* sin = reinterpret_cast<sockaddr_in*>(ua->Address.lpSockaddr);
                    if (InetNtopA(AF_INET, &sin->sin_addr, ipbuf, sizeof(ipbuf))) info.ipv4 = ipbuf;
                } else if (fam == AF_INET6 && info.ipv6.empty()) {
                    auto* sin6 = reinterpret_cast<sockaddr_in6*>(ua->Address.lpSockaddr);
                    if (InetNtopA(AF_INET6, &sin6->sin6_addr, ipbuf, sizeof(ipbuf))) info.ipv6 = ipbuf;
                }
            }
            list.push_back(std::move(info));
        }
    }
#else
    struct ifaddrs* ifaddr = nullptr;
    if (getifaddrs(&ifaddr) == 0 && ifaddr) {
        for (struct ifaddrs* ifa = ifaddr; ifa != nullptr; ifa = ifa->ifa_next) {
            if (!ifa->ifa_name) continue;
            std::string name = ifa->ifa_name;
            auto it = std::find_if(list.begin(), list.end(), [&](const NetworkInterfaceInfo& x) {
                return x.name == name;
            });
            if (it == list.end()) {
                NetworkInterfaceInfo info;
                info.id = name;
                info.name = name;
                info.if_index = if_nametoindex(name.c_str());
                info.is_up = (ifa->ifa_flags & IFF_UP) != 0 && (ifa->ifa_flags & IFF_RUNNING) != 0;
                info.is_loopback = (ifa->ifa_flags & IFF_LOOPBACK) != 0;
                if (info.is_loopback) { info.type = "Loopback"; info.description = "System Loopback Adapter"; }
                else if (name.rfind("wl", 0) == 0) { info.type = "Wi-Fi"; info.description = "Wireless LAN Adapter"; }
                else if (name.rfind("wg", 0) == 0 || name.rfind("tun", 0) == 0 || name.rfind("tap", 0) == 0) {
                    info.type = "VPN/Tunnel"; info.description = "Virtual Tunnel Interface";
                } else if (name.rfind("en", 0) == 0 || name.rfind("eth", 0) == 0) {
                    info.type = "Ethernet"; info.description = "Ethernet Network Adapter";
                } else { info.type = "Other"; info.description = "Network Interface"; }
                list.push_back(std::move(info));
                it = list.end() - 1;
            }
            if (ifa->ifa_addr) {
                char ipbuf[INET6_ADDRSTRLEN] = {};
                if (ifa->ifa_addr->sa_family == AF_INET && it->ipv4.empty()) {
                    auto* sin = reinterpret_cast<sockaddr_in*>(ifa->ifa_addr);
                    if (inet_ntop(AF_INET, &sin->sin_addr, ipbuf, sizeof(ipbuf))) it->ipv4 = ipbuf;
                } else if (ifa->ifa_addr->sa_family == AF_INET6 && it->ipv6.empty()) {
                    auto* sin6 = reinterpret_cast<sockaddr_in6*>(ifa->ifa_addr);
                    if (inet_ntop(AF_INET6, &sin6->sin6_addr, ipbuf, sizeof(ipbuf))) it->ipv6 = ipbuf;
                }
            }
        }
        freeifaddrs(ifaddr);
    }
#endif
    // Default sort: non-loopback UP with IPv4 first, then UP, then Loopback/Down
    std::stable_sort(list.begin(), list.end(), [](const NetworkInterfaceInfo& a, const NetworkInterfaceInfo& b) {
        auto score = [](const NetworkInterfaceInfo& x) {
            int s = 0;
            if (x.is_up) s += 10;
            if (!x.is_loopback) s += 5;
            if (!x.ipv4.empty()) s += 3;
            return s;
        };
        return score(a) > score(b);
    });
    return list;
}

inline std::vector<NetworkInterfaceInfo> apply_priority_order(
    std::vector<NetworkInterfaceInfo> scanned,
    const std::vector<std::string>& priority_order
) {
    if (priority_order.empty()) return scanned;
    std::stable_sort(scanned.begin(), scanned.end(), [&](const NetworkInterfaceInfo& a, const NetworkInterfaceInfo& b) {
        auto idx = [&](const NetworkInterfaceInfo& x) -> size_t {
            for (size_t i = 0; i < priority_order.size(); ++i) {
                if (priority_order[i] == x.id || priority_order[i] == x.name) return i;
            }
            return priority_order.size() + 100;
        };
        return idx(a) < idx(b);
    });
    return scanned;
}

inline const NetworkInterfaceInfo* resolve_interface_for_direction(
    const std::vector<NetworkInterfaceInfo>& ordered,
    const std::string& preferred
) {
    if (!preferred.empty() && preferred != "auto") {
        for (const auto& iface : ordered) {
            if (iface.id == preferred || iface.name == preferred) return &iface;
        }
    }
    for (const auto& iface : ordered) {
        if (iface.is_up && !iface.is_loopback && !iface.ipv4.empty()) return &iface;
    }
    return ordered.empty() ? nullptr : &ordered.front();
}

// Binds an outbound TCP/UDP socket to the chosen direction's local interface IPv4 / IfIndex
inline bool bind_outbound_socket_to_interface(
#ifdef _WIN32
    SOCKET sock,
#else
    int sock,
#endif
    const NetworkInterfaceInfo* iface
) {
    if (!iface || iface->ipv4.empty()) return false;
#ifdef _WIN32
    if (iface->if_index > 0) {
        DWORD idx_net = htonl(iface->if_index);
        setsockopt(sock, IPPROTO_IP, IP_UNICAST_IF, reinterpret_cast<const char*>(&idx_net), sizeof(idx_net));
    }
#else
    if (!iface->name.empty()) {
        setsockopt(sock, SOL_SOCKET, SO_BINDTODEVICE, iface->name.c_str(), static_cast<socklen_t>(iface->name.size() + 1));
    }
#endif
    sockaddr_in local_addr{};
    local_addr.sin_family = AF_INET;
    local_addr.sin_port = 0;
    if (inet_pton(AF_INET, iface->ipv4.c_str(), &local_addr.sin_addr) == 1) {
        return ::bind(sock, reinterpret_cast<sockaddr*>(&local_addr), sizeof(local_addr)) == 0;
    }
    return false;
}

} // namespace tsb
