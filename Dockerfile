FROM node:20-alpine

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.25.1 --activate

# Install dependencies
COPY package.json pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile

# Copy the rest of the application
COPY . .

# Build the Next.js application for production
RUN pnpm build

# Expose the port specified in package.json
EXPOSE 3002

# Start the production server
CMD ["pnpm", "start"]
