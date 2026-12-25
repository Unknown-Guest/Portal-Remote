// Asks the home router to open a port (UPnP), so the PC can be reached from away without router setup.
const dgram = require('dgram');
const net = require('net');

const SERVICES = /WAN(IP|PPP)Connection/;
const isPrivate = (ip) => /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.)/.test(ip);

const TARGETS = ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1', 'upnp:rootdevice'];

// Every device on the home network that answers. The search is sent from the network card that leads to the
// internet, because PCs with VPN or virtual adapters often send it out of the wrong one.
function discover(localIp, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const found = new Set();
    let timer, again;
    const done = () => {
      clearTimeout(timer);
      clearInterval(again);
      try { sock.close(); } catch { /* closed */ }
      if (found.size) resolve([...found]);
      else reject(new Error('No router answered. Turn on UPnP in the router.'));
    };
    sock.on('error', done);
    sock.on('message', (msg, from) => {
      const url = /^location:\s*(\S+)/im.exec(String(msg))?.[1];
      // Only a device on the local network is trusted to be the router.
      try { if (url && found.size < 20 && isPrivate(from.address) && isPrivate(new URL(url).hostname)) found.add(url); } catch { /* bad reply */ }
    });
    const search = () => {
      for (const st of TARGETS) {
        const text = ['M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"', 'MX: 2', `ST: ${st}`, '', ''].join('\r\n');
        sock.send(text, 1900, '239.255.255.250', () => {});
      }
    };
    sock.bind(0, localIp === '127.0.0.1' ? undefined : localIp, () => {
      try { if (localIp !== '127.0.0.1') sock.setMulticastInterface(localIp); } catch { /* the default card is used */ }
      search();
      again = setInterval(search, 1200); // messages like these are sometimes lost
      timer = setTimeout(done, timeout);
    });
  });
}

// The first of those devices that is able to open ports.
async function service(locations) {
  for (const location of [].concat(locations)) {
    try {
      const xml = await (await fetch(location, { signal: AbortSignal.timeout(4000) })).text();
      for (const block of xml.split('<service>').slice(1)) {
        const type = /<serviceType>([^<]+)</.exec(block)?.[1];
        const control = /<controlURL>([^<]+)</.exec(block)?.[1];
        const url = control && new URL(control, location);
        if (type && url && SERVICES.test(type) && isPrivate(url.hostname)) return { type, url: url.href };
      }
    } catch { /* not this one */ }
  }
  throw new Error('This router does not allow ports to be opened');
}

// For routers that will not say: asks a public service what address the internet sees.
async function publicAddress(services = ['https://api.ipify.org', 'https://checkip.amazonaws.com']) {
  for (const url of services) {
    try {
      const ip = (await (await fetch(url, { signal: AbortSignal.timeout(5000) })).text()).trim();
      if (net.isIPv4(ip) && !isPrivate(ip)) return ip;
    } catch { /* try the next */ }
  }
  return null;
}

async function soap(svc, action, args = {}) {
  const inner = Object.entries(args).map(([k, v]) => `<${k}>${String(v).replace(/[<>&]/g, '')}</${k}>`).join('');
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${svc.type}">${inner}</u:${action}></s:Body></s:Envelope>`;
  const res = await fetch(svc.url, { method: 'POST', body, signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${svc.type}#${action}"` } });
  const text = await res.text();
  if (!res.ok) throw new Error(/<errorDescription>([^<]+)</.exec(text)?.[1] || `Router refused (${res.status})`);
  return text;
}

// Opens every port in the list or none of them: [{ port, protocol: 'TCP' | 'UDP' }]
async function open(ports, localIp, find = discover) {
  const svc = await service(await find(localIp));
  const done = [];
  const close = async () => {
    for (const { port, protocol } of done.splice(0)) {
      await soap(svc, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: protocol }).catch(() => {});
    }
  };
  try {
    for (const { port, internal, protocol } of ports) {
      await soap(svc, 'AddPortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: protocol, NewInternalPort: internal ?? port,
        NewInternalClient: localIp, NewEnabled: 1, NewPortMappingDescription: 'Portal Remote', NewLeaseDuration: 0 });
      done.push({ port, protocol });
    }
  } catch (err) {
    await close();
    throw err;
  }
  const ip = /<NewExternalIPAddress>([^<]*)</.exec(await soap(svc, 'GetExternalIPAddress'))?.[1];
  if (!ip || isPrivate(ip)) {
    await close();
    throw new Error('Your internet provider does not give you a public address');
  }
  return { ip, close };
}
module.exports = { open, isPrivate, publicAddress };
