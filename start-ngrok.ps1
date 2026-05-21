# Start ngrok tunnel
# Make sure you have authtoken from https://dashboard.ngrok.com/get-started/your-authtoken

$authToken = "YOUR_AUTH_TOKEN_HERE"  # Replace with your actual token

# Start ngrok
Write-Host "🚀 Starting ngrok tunnel on port 3000..."
Write-Host "Visit https://dashboard.ngrok.com/status to see your tunnel"
Write-Host ""

Start-Process -NoNewWindow -FilePath "cmd.exe" -ArgumentList "/c", `
  "curl -s http://localhost:4040/api/tunnels | findstr url"

# Open ngrok web interface
Start-Process "http://localhost:4040"

Write-Host "Opening ngrok web interface in browser..."
Write-Host ""
Write-Host "Once ngrok starts, copy the HTTPS URL (e.g., https://abc123.ngrok.io)"
Write-Host "Add it to your .env file as WEBHOOK_URL"