// Přístup ke Klíčence macOS. Soukromý klíč nikdy neopustí systém.
//   certstore list             -> JSON [{ id, cert, chain }]
//   certstore sign <sha1>      stdin: data v base64 -> podpis v base64
//   certstore trust            stdin: JSON { roots, requests: [{ certs, time }] } -> JSON [true | false | null]
//                              `roots` platí jako důvěryhodné vedle kořenů systému
// Návratový kód: 0 hotovo, 2 zrušil uživatel, jiný je chyba s textem na chybovém výstupu.
// Svolení „Vždy povolit“ v Klíčence platí jen pro nezměněný program, po každé změně se systém uživatelů zeptá znovu.
import CryptoKit
import CryptoTokenKit
import Foundation
import LocalAuthentication
import Security

func fail(_ message: String, code: Int32 = 1) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(code)
}
func message(_ status: OSStatus) -> String {
    SecCopyErrorMessageString(status, nil) as String? ?? "OSStatus \(status)"
}
func emit(_ value: Any) {
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: value))
}
func input() -> Data { FileHandle.standardInput.readDataToEndOfFile() }

/// Podpis zrušil sám uživatel. Stejné číslo znamená v každé části systému něco jiného, třeba -2 je u tokenu ztracené spojení.
func isCancelled(_ error: CFError) -> Bool {
    let code = CFErrorGetCode(error)
    switch CFErrorGetDomain(error) as String {
    case NSOSStatusErrorDomain: return code == errSecUserCanceled || code == errSecAuthFailed // druhé je i odmítnutí v dotazu Klíčenky
    case LAError.errorDomain: return code == LAError.Code.userCancel.rawValue
    case TKError.errorDomain: return code == TKError.Code.canceledByUser.rawValue
    default: return false
    }
}

func identities() -> [(identity: SecIdentity, cert: SecCertificate, der: Data, id: String)] {
    let query: [CFString: Any] = [kSecClass: kSecClassIdentity, kSecMatchLimit: kSecMatchLimitAll, kSecReturnRef: true]
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess, let items = result as? [SecIdentity] else { fail(message(status)) }
    return items.compactMap { identity in
        var cert: SecCertificate?
        guard SecIdentityCopyCertificate(identity, &cert) == errSecSuccess, let cert else { return nil }
        let der = SecCertificateCopyData(cert) as Data
        let id = Insecure.SHA1.hash(data: der).map { String(format: "%02x", $0) }.joined()
        return (identity, cert, der, id)
    }
}

func makeTrust(_ certs: [SecCertificate]) -> SecTrust {
    var trust: SecTrust?
    let status = SecTrustCreateWithCertificates(certs as CFArray, SecPolicyCreateBasicX509(), &trust)
    guard status == errSecSuccess, let trust else { fail(message(status)) }
    // Adresy v cizím certifikátu určuje jeho autor, proto se při kontrole nic nestahuje.
    SecTrustSetNetworkFetchAllowed(trust, false)
    return trust
}

let args = CommandLine.arguments
switch args.dropFirst().first {
case "list":
    emit(identities().map { item -> [String: Any] in
        let trust = makeTrust([item.cert])
        _ = SecTrustEvaluateWithError(trust, nil)
        let chain = (SecTrustCopyCertificateChain(trust) as? [SecCertificate] ?? []).dropFirst()
        return ["id": item.id, "cert": item.der.base64EncodedString(),
                "chain": chain.map { (SecCertificateCopyData($0) as Data).base64EncodedString() }]
    })

case "sign":
    guard args.count == 3, let data = Data(base64Encoded: input(), options: .ignoreUnknownCharacters) else { fail("Chybné zadání.") }
    guard let item = identities().first(where: { $0.id == args[2] }) else { fail("Certifikát v úložišti není.") }
    var key: SecKey?
    let status = SecIdentityCopyPrivateKey(item.identity, &key)
    guard status == errSecSuccess, let key else { fail(message(status)) }
    let type = (SecKeyCopyAttributes(key) as? [CFString: Any])?[kSecAttrKeyType] as? String
    let algorithm: SecKeyAlgorithm = type == kSecAttrKeyTypeRSA as String
        ? .rsaSignatureMessagePKCS1v15SHA256 : .ecdsaSignatureMessageX962SHA256
    var error: Unmanaged<CFError>?
    guard let signature = SecKeyCreateSignature(key, algorithm, data as CFData, &error) as Data? else {
        let e = error!.takeRetainedValue()
        fail(CFErrorCopyDescription(e) as String, code: isCancelled(e) ? 2 : 1)
    }
    print(signature.base64EncodedString())

case "trust":
    guard let query = try? JSONSerialization.jsonObject(with: input()) as? [String: Any],
          let requests = query["requests"] as? [[String: Any]] else { fail("Chybné zadání.") }
    func decode(_ value: Any?) -> [SecCertificate] {
        (value as? [String] ?? []).compactMap { Data(base64Encoded: $0) }.compactMap { SecCertificateCreateWithData(nil, $0 as CFData) }
    }
    let roots = decode(query["roots"])
    emit(requests.map { request -> Any in
        let list = request["certs"] as? [String] ?? []
        let certs = decode(list)
        guard !certs.isEmpty, certs.count == list.count else { return NSNull() }
        let trust = makeTrust(certs)
        SecTrustSetAnchorCertificates(trust, roots as CFArray)
        SecTrustSetAnchorCertificatesOnly(trust, false)
        if let time = request["time"] as? Double { SecTrustSetVerifyDate(trust, Date(timeIntervalSince1970: time) as CFDate) }
        return SecTrustEvaluateWithError(trust, nil)
    })

default:
    fail("Použití: certstore list | sign <sha1> | trust")
}
