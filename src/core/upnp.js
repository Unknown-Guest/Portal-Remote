// Asks the home router to open a port (UPnP), so the PC can be reached from away without router setup.
const dgram = require('dgram');

const SERVICES = /WAN(IP|PPP)Connection/;
const isPrivate = (ip) => /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.)/.test(ip);

function discover(timeout = 3000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    const done = (fn, v) => { clearTimeout(timer); try { sock.close(); } catch { /* closed */ } fn(v); };
    const timer = setTimeout(() => done(reject, new Error('No router answered. Turn on UPnP in the router.')), timeout);
    sock.on('error', (e) => done(reject, e));
    sock.on('message', (msg, from) => {
      const url = /^location:\s*(\S+)/im.exec(String(msg))?.[1];
      // Only a device on the local network is trusted to be the router.
      try { if (url && isPrivate(from.address) && isPrivate(new URL(url).hostname)) done(resolve, url); } catch { /* bad reply */ }
    });
    const search = ['M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"', 'MX: 2',
      'ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1', '', ''].join('\r\n');
    sock.send(search, 1900, '239.255.255.250', (e) => e && done(reject, e));
  });
}

async function service(location) {
  const xml = await (await fetch(location, { signal: AbortSignal.timeout(5000) })).text();
  for (const block of xml.split('<service>').slice(1)) {
    const type = /<serviceType>([^<]+)</.exec(block)?.[1];
    const control = /<controlURL>([^<]+)</.exec(block)?.[1];
    if (type && control && SERVICES.test(type)) return { type, url: new URL(control, location).href };
  }
  throw new Error('This router does not allow ports to be opened');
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
  const svc = await service(await find());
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
module.exports = { open, isPrivate };
