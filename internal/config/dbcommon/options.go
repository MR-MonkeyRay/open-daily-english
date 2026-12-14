// Package dbcommon holds connection primitives shared by the API and ETL loaders.
package dbcommon

import (
	"crypto/tls"
	"crypto/x509"
	"strings"
)

// TrimPasswordNewline removes one trailing CRLF or LF and leaves all other bytes intact.
func TrimPasswordNewline(password string) string {
	if trimmed, ok := strings.CutSuffix(password, "\r\n"); ok {
		return trimmed
	}
	return strings.TrimSuffix(password, "\n")
}

// VerifyFullTLS verifies the certificate chain and server identity.
// A nil roots pool uses the system roots.
func VerifyFullTLS(host, serverName string, roots *x509.CertPool) *tls.Config {
	if serverName == "" {
		serverName = host
	}
	return &tls.Config{MinVersion: tls.VersionTLS12, ServerName: serverName, RootCAs: roots}
}
